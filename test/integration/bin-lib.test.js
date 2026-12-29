// Integration tier: `bin/lib.js` — dependency-free install helpers (flag parsing,
// tui entry normalization, config-entry round-trips, plugin file removal).
// Temp dirs come from `test/helpers/tmp.js`; the real config dir is never used.
//
// Requires a prior `bun run build`: the plugin-file tests read dist/plugins/*.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkHostInstall,
  cliErrorMessage,
  createTempFile,
  describeHostInstall,
  ensureServerEntry,
  ensureTuiEntry,
  explicitTargetInfo,
  explicitTargets,
  linkPluginFiles,
  normalizeTuiEntry,
  openCodeDirFromArgv,
  parseJsonTolerant,
  parseOptionalToggle,
  preflightConfigs,
  readJsonFile,
  parseTargetChoice,
  parseTargetList,
  planToggles,
  readFlag,
  readTuiSelection,
  resolveStatusTargets,
  removePluginFiles,
  removeServerEntry,
  removeTuiEntry,
} from "../../bin/lib.js";
import { makeTempDir } from "../helpers/tmp.js";

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// Run `fn(dir)` against a fresh mkdtemp dir and always clean it up.
function withTempDir(fn) {
  const tmp = makeTempDir();
  try {
    fn(tmp.dir);
  } finally {
    tmp.cleanup();
  }
}

// Deployed plugin files are bundled self-contained: shared.ts is inlined,
// so no relative `./shared` import may remain and the entry markers must be
// present (proves the shared helpers resolved into the bundle).
function assertDeployedSelfContained(pluginsDir, fileName, marker) {
  const content = fs.readFileSync(path.join(pluginsDir, fileName), "utf8");
  assert.ok(!content.includes('from "./shared'), `${fileName} must not import from "./shared"`);
  assert.ok(!content.includes("from './shared"), `${fileName} must not import from './shared'`);
  assert.ok(!content.includes('from "./'), `${fileName} must have no relative imports`);
  assert.ok(!content.includes("from './"), `${fileName} must have no relative imports`);
  assert.ok(content.includes(marker), `${fileName} must contain ${marker}`);
}

// --- flag parsing and tui entry normalization ---

test("parseOptionalToggle parses flags and rejects invalid values", () => {
  assert.equal(parseOptionalToggle(["--sidebar", "1"], "--sidebar"), true);
  assert.equal(parseOptionalToggle(["--sidebar=false"], "--sidebar"), false);
  assert.equal(parseOptionalToggle([], "--sidebar"), null);
  assert.throws(
    () => parseOptionalToggle(["--sidebar", "yes"], "--sidebar"),
    /invalid value for --sidebar/,
  );
});

test("cliErrorMessage prefixes exactly once and never includes a stack", () => {
  assert.equal(cliErrorMessage(new Error("boom")), "oc-go-usage-display: boom");
  assert.equal(
    cliErrorMessage(new Error("oc-go-usage-display: repo bundle missing")),
    "oc-go-usage-display: repo bundle missing",
  );
  assert.equal(cliErrorMessage("plain failure"), "oc-go-usage-display: plain failure");
  assert.equal(cliErrorMessage(new Error("")), "oc-go-usage-display: unknown error");
  const stack = cliErrorMessage(new Error("boom"));
  assert.ok(!stack.includes("\n"), "message must be a single line");
});

test("cliErrorMessage collapses multi-line input to a single line", () => {
  assert.equal(
    cliErrorMessage(new Error("npm ERR! code E404\nnpm ERR! 404 Not Found\t(npm)")),
    "oc-go-usage-display: npm ERR! code E404 npm ERR! 404 Not Found (npm)",
  );
  // An already-prefixed multi-line message keeps the prefix exactly once.
  assert.equal(
    cliErrorMessage(new Error("oc-go-usage-display: first\n  second")),
    "oc-go-usage-display: first second",
  );
  const collapsed = cliErrorMessage(new Error("line one\r\nline two"));
  assert.ok(!collapsed.includes("\n"), "multi-line input must collapse to one line");
  assert.ok(!collapsed.includes("\r"), "carriage returns must collapse as well");
});

test("normalizeTuiEntry handles string, tuple, and invalid entries", () => {
  assert.deepStrictEqual(normalizeTuiEntry("./plugins/oc-go-usage-display.tsx"), {
    spec: "./plugins/oc-go-usage-display.tsx",
    sidebar: null,
    statusline: null,
  });
  assert.deepStrictEqual(
    normalizeTuiEntry(["./plugins/oc-go-usage-display.tsx", { sidebar: true, statusline: false }]),
    { spec: "./plugins/oc-go-usage-display.tsx", sidebar: true, statusline: false },
  );
  assert.equal(normalizeTuiEntry(42), null);
  assert.deepStrictEqual(normalizeTuiEntry(["./plugins/oc-go-usage-display.tsx", "nope"]), {
    spec: "./plugins/oc-go-usage-display.tsx",
    sidebar: null,
    statusline: null,
  });
});

test("ensureTuiEntry round-trips through readTuiSelection in a temp dir", () => {
  withTempDir((dir) => {
    const written = ensureTuiEntry(dir, { sidebar: true, statusline: false });
    assert.equal(written.changed, true);
    assert.deepStrictEqual(readTuiSelection(dir), {
      found: true,
      entry: true,
      sidebar: true,
      statusline: false,
    });
    const repeated = ensureTuiEntry(dir, { sidebar: true, statusline: false });
    assert.equal(repeated.changed, false);
  });
});

// --- remove* round-trips (mkdtemp config dirs) ---

test("removePluginFiles removes a symlink install and reruns idempotently", () => {
  withTempDir((dir) => {
    const pluginsDir = path.join(dir, "plugins", "oc-go-usage-display-v1");
    linkPluginFiles(REPO_DIR, dir, "symlink");
    assert.equal(
      fs.lstatSync(path.join(pluginsDir, "oc-go-usage-display.ts")).isSymbolicLink(),
      true,
    );
    assert.equal(
      fs.lstatSync(path.join(pluginsDir, "oc-go-usage-display.tsx")).isSymbolicLink(),
      true,
    );
    assertDeployedSelfContained(pluginsDir, "oc-go-usage-display.ts", "go_usage");
    assertDeployedSelfContained(pluginsDir, "oc-go-usage-display.tsx", "sidebar_content");
    const first = removePluginFiles(dir);
    assert.deepStrictEqual([...first.removed].sort(), [
      "oc-go-usage-display.ts",
      "oc-go-usage-display.tsx",
    ]);
    assert.deepStrictEqual(first.kept, []);
    const second = removePluginFiles(dir);
    assert.deepStrictEqual(second.removed, []);
    assert.deepStrictEqual(second.kept, []);
  });
});

test("removePluginFiles removes a copy (file) install and reruns idempotently", () => {
  withTempDir((dir) => {
    const pluginsDir = path.join(dir, "plugins", "oc-go-usage-display-v1");
    linkPluginFiles(REPO_DIR, dir, "copy");
    assert.equal(fs.lstatSync(path.join(pluginsDir, "oc-go-usage-display.ts")).isFile(), true);
    assert.equal(fs.lstatSync(path.join(pluginsDir, "oc-go-usage-display.tsx")).isFile(), true);
    assertDeployedSelfContained(pluginsDir, "oc-go-usage-display.ts", "go_usage");
    assertDeployedSelfContained(pluginsDir, "oc-go-usage-display.tsx", "sidebar_content");
    const first = removePluginFiles(dir);
    assert.deepStrictEqual([...first.removed].sort(), [
      "oc-go-usage-display.ts",
      "oc-go-usage-display.tsx",
    ]);
    const second = removePluginFiles(dir);
    assert.deepStrictEqual(second.removed, []);
    assert.deepStrictEqual(second.kept, []);
  });
});

test("linkPluginFiles copy mode refuses a directory target with an actionable error", () => {
  withTempDir((dir) => {
    const directoryTarget = path.join(
      dir,
      "plugins",
      "oc-go-usage-display-v1",
      "oc-go-usage-display.ts",
    );
    fs.mkdirSync(directoryTarget, { recursive: true });
    assert.throws(
      () => linkPluginFiles(REPO_DIR, dir, "copy"),
      /cannot replace a directory with the plugin file/,
    );
    // The directory survives (nothing destructive happened before the check).
    assert.equal(fs.statSync(directoryTarget).isDirectory(), true);
  });
});

test("removePluginFiles keeps directories and removes only files", () => {
  withTempDir((dir) => {
    const pluginsDir = path.join(dir, "plugins", "oc-go-usage-display-v1");
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, "oc-go-usage-display.ts"), { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, "oc-go-usage-display.tsx"), "copy\n", "utf8");
    const result = removePluginFiles(dir);
    assert.deepStrictEqual(result.removed, ["oc-go-usage-display.tsx"]);
    assert.deepStrictEqual(result.kept, ["oc-go-usage-display.ts"]);
    assert.equal(fs.statSync(path.join(pluginsDir, "oc-go-usage-display.ts")).isDirectory(), true);
  });
});

test("opencode install migrates a flat v1 layout into its own subdirectory", () => {
  withTempDir((dir) => {
    const pluginsDir = path.join(dir, "plugins");
    fs.mkdirSync(pluginsDir, { recursive: true });
    for (const fileName of ["oc-go-usage-display.ts", "oc-go-usage-display.tsx"]) {
      fs.writeFileSync(path.join(pluginsDir, fileName), "stale", "utf8");
    }
    fs.writeFileSync(
      path.join(dir, "opencode.jsonc"),
      JSON.stringify({ plugin: ["./plugins/oc-go-usage-display.ts", "other"] }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "tui.json"),
      JSON.stringify({
        plugin: [
          ["./plugins/oc-go-usage-display.tsx", { sidebar: false, statusline: true }],
          "other",
        ],
      }),
      "utf8",
    );

    linkPluginFiles(REPO_DIR, dir, "copy");

    assert.equal(fs.existsSync(path.join(pluginsDir, "oc-go-usage-display.ts")), false);
    assert.equal(fs.existsSync(path.join(pluginsDir, "oc-go-usage-display.tsx")), false);
    assertDeployedSelfContained(
      path.join(pluginsDir, "oc-go-usage-display-v1"),
      "oc-go-usage-display.ts",
      "go_usage",
    );
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(path.join(dir, "opencode.jsonc"), "utf8")).plugin,
      ["./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts", "other"],
    );
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, "tui.json"), "utf8")).plugin, [
      [
        "./plugins/oc-go-usage-display-v1/oc-go-usage-display.tsx",
        { sidebar: false, statusline: true },
      ],
      "other",
    ]);
  });
});

test("opencode-v2 install moves a legacy flat v1 install out of discovery", () => {
  withTempDir((dir) => {
    const pluginsDir = path.join(dir, "plugins");
    fs.mkdirSync(pluginsDir, { recursive: true });
    for (const fileName of ["oc-go-usage-display.ts", "oc-go-usage-display.tsx"]) {
      fs.writeFileSync(path.join(pluginsDir, fileName), "stale", "utf8");
    }
    fs.writeFileSync(
      path.join(dir, "opencode.jsonc"),
      JSON.stringify({ plugin: ["./plugins/oc-go-usage-display.ts"] }),
      "utf8",
    );

    linkPluginFiles(REPO_DIR, dir, "copy", "opencode-v2");

    assert.equal(fs.existsSync(path.join(pluginsDir, "oc-go-usage-display.ts")), false);
    assert.equal(
      fs.readFileSync(
        path.join(pluginsDir, "oc-go-usage-display-v1", "oc-go-usage-display.ts"),
        "utf8",
      ),
      "stale",
      "the v1 install is moved out of v2 discovery, not deleted",
    );
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(path.join(dir, "opencode.jsonc"), "utf8")).plugin,
      ["./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts"],
    );
    assert.equal(fs.existsSync(path.join(pluginsDir, "oc-go-usage-display", "index.ts")), true);
  });
});

// --- host-aware install helpers (Kilo layout) ---

test("kilo install round-trips through its own bundles and plain tui entry", () => {
  withTempDir((dir) => {
    linkPluginFiles(REPO_DIR, dir, "copy", "kilo");
    const pluginsDir = path.join(dir, "plugins");
    assertDeployedSelfContained(pluginsDir, "oc-go-usage-display.kilo.ts", "go_usage");
    assertDeployedSelfContained(pluginsDir, "oc-go-usage-display.kilo.tsx", "sidebar_content");
    assert.equal(fs.existsSync(path.join(pluginsDir, "oc-go-usage-display.ts")), false);

    const server = ensureServerEntry(dir, { host: "kilo" });
    assert.equal(server.present, true);
    assert.equal(fs.existsSync(path.join(dir, "kilo.json")), true);
    assert.equal(fs.existsSync(path.join(dir, "opencode.jsonc")), false);
    const kiloConfig = JSON.parse(fs.readFileSync(path.join(dir, "kilo.json"), "utf8"));
    // Kilo does not resolve `./...` against its config dir, so the entry is the
    // absolute installed path.
    assert.deepStrictEqual(kiloConfig.plugin, [
      path.join(dir, "plugins", "oc-go-usage-display.kilo.ts"),
    ]);

    const tui = ensureTuiEntry(dir, { host: "kilo" });
    assert.equal(tui.entry, true);
    assert.equal(tui.sidebar, null);
    const tuiConfig = JSON.parse(fs.readFileSync(path.join(dir, "tui.json"), "utf8"));
    assert.deepStrictEqual(tuiConfig.plugin, [
      path.join(dir, "plugins", "oc-go-usage-display.kilo.tsx"),
    ]);

    const report = checkHostInstall("kilo", dir, REPO_DIR);
    assert.deepStrictEqual(report.problems, []);

    const removed = removePluginFiles(dir, "kilo");
    assert.deepStrictEqual([...removed.removed].sort(), [
      "oc-go-usage-display.kilo.ts",
      "oc-go-usage-display.kilo.tsx",
    ]);
    assert.equal(removeServerEntry(dir, { host: "kilo" }).changed, true);
    assert.equal(removeTuiEntry(dir, "kilo").changed, true);
  });
});

test("kilo tui.json rejects sidebar/statusline options with a clear error", () => {
  withTempDir((dir) => {
    assert.throws(
      () => ensureTuiEntry(dir, { host: "kilo", sidebar: true }),
      /do not apply to kilo/,
    );
    assert.throws(
      () => ensureTuiEntry(dir, { host: "kilo", statusline: false }),
      /do not apply to kilo/,
    );
  });
});

test("opencode-v2 install deploys a discovered package and registers its server entry", () => {
  withTempDir((dir) => {
    linkPluginFiles(REPO_DIR, dir, "copy", "opencode-v2");
    const packageDir = path.join(dir, "plugins", "oc-go-usage-display");
    assertDeployedSelfContained(packageDir, "index.ts", "go_usage");
    assertDeployedSelfContained(packageDir, "tui.ts", "sidebar.content");

    const server = ensureServerEntry(dir, { host: "opencode-v2" });
    assert.equal(server.present, true);
    assert.equal(server.discovered, true);
    // A headless `serve` only loads what the config names, so discovery alone
    // is not enough: the package directory is the server entry as well.
    const config = JSON.parse(fs.readFileSync(path.join(dir, "opencode.jsonc"), "utf8"));
    assert.equal("plugin" in config, false, "v2 config must not use the v1 `plugin` key");
    assert.deepStrictEqual(config.plugins, [packageDir]);
    // v2 has no TUI config file; the CLI half comes from discovery.
    assert.equal(fs.existsSync(path.join(dir, "cli.json")), false);
    assert.equal(fs.existsSync(path.join(dir, "tui.json")), false);

    const tui = ensureTuiEntry(dir, { host: "opencode-v2" });
    assert.equal(tui.entry, true);
    assert.equal(tui.sidebar, null);
    assert.throws(
      () => ensureTuiEntry(dir, { host: "opencode-v2", sidebar: true }),
      /do not apply to opencode-v2/,
    );

    const report = checkHostInstall("opencode-v2", dir, REPO_DIR);
    assert.deepStrictEqual(report.problems, []);

    assert.equal(removeServerEntry(dir, { host: "opencode-v2" }).changed, true);
    const after = JSON.parse(fs.readFileSync(path.join(dir, "opencode.jsonc"), "utf8"));
    assert.deepStrictEqual(after.plugins, []);

    const removed = removePluginFiles(dir, "opencode-v2");
    assert.deepStrictEqual(removed.removed.sort(), ["index.ts", "tui.ts"]);
    assert.equal(fs.existsSync(packageDir), false);
  });
});

test("opencode-v2 install migrates flat v2 bundles and their config entries", () => {
  withTempDir((dir) => {
    const pluginsDir = path.join(dir, "plugins");
    fs.mkdirSync(pluginsDir, { recursive: true });
    for (const fileName of ["oc-go-usage-display.v2.ts", "oc-go-usage-display.v2.tui.ts"]) {
      fs.writeFileSync(path.join(pluginsDir, fileName), "stale", "utf8");
    }
    const serverSpec = path.join(pluginsDir, "oc-go-usage-display.v2.ts");
    const tuiSpec = path.join(pluginsDir, "oc-go-usage-display.v2.tui.ts");
    fs.writeFileSync(
      path.join(dir, "opencode.jsonc"),
      JSON.stringify({ plugins: [serverSpec, "other"] }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "cli.json"),
      JSON.stringify({ plugins: [{ package: tuiSpec }, "other"] }),
      "utf8",
    );

    linkPluginFiles(REPO_DIR, dir, "copy", "opencode-v2");

    assert.equal(fs.existsSync(path.join(pluginsDir, "oc-go-usage-display.v2.ts")), false);
    assert.equal(fs.existsSync(path.join(pluginsDir, "oc-go-usage-display.v2.tui.ts")), false);
    assert.equal(fs.existsSync(path.join(pluginsDir, "oc-go-usage-display", "index.ts")), true);
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(path.join(dir, "opencode.jsonc"), "utf8")).plugins,
      ["other"],
    );
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(path.join(dir, "cli.json"), "utf8")).plugins,
      ["other"],
    );

    ensureServerEntry(dir, { host: "opencode-v2" });
    const migrated = JSON.parse(fs.readFileSync(path.join(dir, "opencode.jsonc"), "utf8")).plugins;
    assert.deepStrictEqual(migrated, ["other", path.join(pluginsDir, "oc-go-usage-display")]);
  });
});

test("opencode-v2 remove clears a legacy flat v2 install", () => {
  withTempDir((dir) => {
    const pluginsDir = path.join(dir, "plugins");
    fs.mkdirSync(pluginsDir, { recursive: true });
    for (const fileName of ["oc-go-usage-display.v2.ts", "oc-go-usage-display.v2.tui.ts"]) {
      fs.writeFileSync(path.join(pluginsDir, fileName), "stale", "utf8");
    }
    const serverSpec = path.join(pluginsDir, "oc-go-usage-display.v2.ts");
    const tuiSpec = path.join(pluginsDir, "oc-go-usage-display.v2.tui.ts");
    fs.writeFileSync(
      path.join(dir, "opencode.jsonc"),
      JSON.stringify({ plugins: [serverSpec] }),
      "utf8",
    );
    fs.writeFileSync(path.join(dir, "cli.json"), JSON.stringify({ plugins: [tuiSpec] }), "utf8");
    fs.writeFileSync(path.join(dir, "tui.json"), JSON.stringify({ plugin: [tuiSpec] }), "utf8");

    removePluginFiles(dir, "opencode-v2");
    removeServerEntry(dir, { host: "opencode-v2" });
    removeTuiEntry(dir, "opencode-v2");

    assert.equal(fs.existsSync(serverSpec), false);
    assert.equal(fs.existsSync(tuiSpec), false);
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(path.join(dir, "opencode.jsonc"), "utf8")).plugins,
      [],
    );
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(path.join(dir, "cli.json"), "utf8")).plugins,
      [],
    );
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(path.join(dir, "tui.json"), "utf8")).plugin,
      [],
    );
  });
});

test("parseTargetList and parseTargetChoice resolve target selections", () => {
  assert.deepStrictEqual(parseTargetList("kilo"), ["kilo"]);
  assert.deepStrictEqual(parseTargetList("all"), ["opencode", "kilo", "opencode-v2"]);
  assert.deepStrictEqual(parseTargetList("kilo,opencode"), ["kilo", "opencode"]);
  assert.deepStrictEqual(parseTargetList("opencode-v2"), ["opencode-v2"]);
  assert.throws(() => parseTargetList("vim"), /unknown target/);
  assert.deepStrictEqual(parseTargetChoice("", ["opencode", "kilo"]), ["opencode", "kilo"]);
  assert.deepStrictEqual(parseTargetChoice("2", ["opencode", "kilo"]), ["kilo"]);
  assert.deepStrictEqual(parseTargetChoice("1,2", ["opencode", "kilo"]), ["opencode", "kilo"]);
  assert.throws(() => parseTargetChoice("3", ["opencode", "kilo"]), /invalid selection/);
  assert.throws(() => parseTargetChoice("nope", ["opencode", "kilo"]), /invalid selection/);
});

test("removeServerEntry removes the entry and preserves comments on no-op rerun", () => {
  withTempDir((dir) => {
    const ensured = ensureServerEntry(dir);
    assert.equal(ensured.changed, true);
    const first = removeServerEntry(dir);
    assert.equal(first.changed, true);
    assert.equal(first.present, false);
    // No-op rerun must skip the write: seed comments and confirm untouched.
    const filePath = path.join(dir, "opencode.jsonc");
    const withComments = `{\n  // keep me\n  "plugin": []\n}\n`;
    fs.writeFileSync(filePath, withComments, "utf8");
    const second = removeServerEntry(dir);
    assert.equal(second.changed, false);
    assert.equal(fs.readFileSync(filePath, "utf8"), withComments);
  });
});

test("removeTuiEntry removes the entry and preserves comments on no-op rerun", () => {
  withTempDir((dir) => {
    const ensured = ensureTuiEntry(dir, { sidebar: true, statusline: true });
    assert.equal(ensured.changed, true);
    const first = removeTuiEntry(dir);
    assert.equal(first.changed, true);
    assert.equal(first.present, false);
    const filePath = path.join(dir, "tui.json");
    const withComments = `{\n  // keep me\n  "plugin": []\n}\n`;
    fs.writeFileSync(filePath, withComments, "utf8");
    const second = removeTuiEntry(dir);
    assert.equal(second.changed, false);
    assert.equal(fs.readFileSync(filePath, "utf8"), withComments);
  });
});

test("parseJsonTolerant accepts trailing commas without touching string contents", () => {
  assert.deepEqual(parseJsonTolerant('{\n  // c\n  "plugin": ["a,]", "b",],\n}\n', "x.jsonc"), {
    plugin: ["a,]", "b"],
  });
  assert.deepEqual(parseJsonTolerant('\uFEFF{"plugin": []}', "x.json"), { plugin: [] });
});

test("createTempFile keeps the copy of an existing config private and never reuses a path", () => {
  withTempDir((dir) => {
    const modeOf = (file) => fs.statSync(file).mode & 0o777;
    const replacement = path.join(dir, "replacement");
    createTempFile(replacement, "secret", { replacesExisting: true });
    assert.equal(modeOf(replacement), 0o600);

    const ordinary = path.join(dir, "ordinary");
    fs.writeFileSync(ordinary, "");
    const fresh = path.join(dir, "fresh");
    createTempFile(fresh, "new", { replacesExisting: false });
    assert.equal(modeOf(fresh), modeOf(ordinary));

    assert.throws(() => createTempFile(replacement, "again", { replacesExisting: true }), /EEXIST/);
    assert.equal(fs.readFileSync(replacement, "utf8"), "secret");
  });
});

test("ensureServerEntry preserves comments, CRLF, trailing commas, mode, and a symlinked file", () => {
  withTempDir((dir) => {
    const realDir = path.join(dir, "real");
    fs.mkdirSync(realDir, { recursive: true });
    const realFile = path.join(realDir, "opencode.jsonc");
    const seeded = '{\r\n  // mine\r\n  "plugin": ["other",],\r\n}\r\n';
    fs.writeFileSync(realFile, seeded, "utf8");
    fs.chmodSync(realFile, 0o640);
    const linkPath = path.join(dir, "opencode.jsonc");
    fs.symlinkSync(realFile, linkPath);

    const ensured = ensureServerEntry(dir);
    assert.equal(ensured.changed, true);
    assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(linkPath), realFile);
    assert.equal(fs.statSync(realFile).mode & 0o777, 0o640);
    const text = fs.readFileSync(realFile, "utf8");
    assert.ok(text.includes("// mine"), text);
    assert.ok(!/(?<!\r)\n/.test(text), `no lone LF may be introduced: ${JSON.stringify(text)}`);
    assert.deepEqual(parseJsonTolerant(text, realFile).plugin, [
      "other",
      "./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts",
    ]);
  });
});

test("a no-op ensure writes nothing", () => {
  withTempDir((dir) => {
    ensureServerEntry(dir);
    const filePath = path.join(dir, "opencode.jsonc");
    const before = fs.readFileSync(filePath, "utf8");
    const past = new Date("2001-01-01T00:00:00Z");
    fs.utimesSync(filePath, past, past);
    const again = ensureServerEntry(dir);
    assert.equal(again.changed, false);
    assert.equal(fs.readFileSync(filePath, "utf8"), before);
    assert.equal(fs.statSync(filePath).mtime.getTime(), past.getTime());
  });
});

test("a non-array plugin value fails clearly and leaves the file untouched", () => {
  withTempDir((dir) => {
    const filePath = path.join(dir, "opencode.jsonc");
    const seeded = '{\n  // keep\n  "plugin": "oc-go-usage-display.ts"\n}\n';
    fs.writeFileSync(filePath, seeded, "utf8");
    assert.throws(() => ensureServerEntry(dir), /"plugin" in .*opencode\.jsonc is not an array/);
    assert.equal(fs.readFileSync(filePath, "utf8"), seeded);
  });
});

test("duplicate top-level keys fail clearly and leave the file untouched", () => {
  withTempDir((dir) => {
    const filePath = path.join(dir, "opencode.jsonc");
    const seeded =
      '{\n  "plugin": [],\n  "plugin": ["./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts"]\n}\n';
    fs.writeFileSync(filePath, seeded, "utf8");
    assert.throws(() => ensureServerEntry(dir), /duplicate top-level key "plugin"/);
    assert.equal(fs.readFileSync(filePath, "utf8"), seeded);
  });
});

test("an entry living only in opencode.json is seen, not duplicated, and removed", () => {
  withTempDir((dir) => {
    const spec = "./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts";
    fs.writeFileSync(
      path.join(dir, "opencode.json"),
      JSON.stringify({ plugin: [spec, "other"] }),
      "utf8",
    );
    const ensured = ensureServerEntry(dir);
    assert.equal(ensured.present, true);
    assert.equal(ensured.changed, false);
    assert.equal(fs.existsSync(path.join(dir, "opencode.jsonc")), false);
    assert.equal(describeHostInstall("opencode", dir).server.entry, true);
    const removed = removeServerEntry(dir);
    assert.equal(removed.changed, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "opencode.json"), "utf8")).plugin, [
      "other",
    ]);
  });
});

test("removeServerEntry cleans both opencode.json and opencode.jsonc", () => {
  withTempDir((dir) => {
    const spec = "./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts";
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({ plugin: [spec] }), "utf8");
    fs.writeFileSync(
      path.join(dir, "opencode.jsonc"),
      JSON.stringify({ plugin: ["other", spec] }),
      "utf8",
    );
    const removed = removeServerEntry(dir);
    assert.equal(removed.changed, true);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(dir, "opencode.json"), "utf8")).plugin,
      [],
    );
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "opencode.jsonc"), "utf8")).plugin, [
      "other",
    ]);
  });
});

test("opencode-v2 entries in opencode.json count for ensure and describe", () => {
  withTempDir((dir) => {
    linkPluginFiles(REPO_DIR, dir, "copy", "opencode-v2");
    const packageDir = path.join(dir, "plugins", "oc-go-usage-display");
    fs.writeFileSync(
      path.join(dir, "opencode.json"),
      JSON.stringify({ plugins: [packageDir] }),
      "utf8",
    );
    const ensured = ensureServerEntry(dir, { host: "opencode-v2" });
    assert.deepEqual(ensured, { changed: false, present: true, discovered: true });
    assert.equal(fs.existsSync(path.join(dir, "opencode.jsonc")), false);
    assert.equal(describeHostInstall("opencode-v2", dir).server.entry, true);
    assert.equal(checkHostInstall("opencode-v2", dir, REPO_DIR).problems.length, 0);
    assert.equal(removeServerEntry(dir, { host: "opencode-v2" }).changed, true);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(dir, "opencode.json"), "utf8")).plugins,
      [],
    );
  });
});

test("legacy flat specs are rewritten in place even when the flat files are gone, without duplicates", () => {
  withTempDir((dir) => {
    const serverText =
      '{\n  // user comment\n  "plugin": [\n    "./plugins/oc-go-usage-display.ts",\n    "./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts",\n  ],\n}\n';
    fs.writeFileSync(path.join(dir, "opencode.jsonc"), serverText, "utf8");
    const tuiText =
      '{\n  "plugin": [\n    ["./plugins/oc-go-usage-display.tsx", { "sidebar": false, "statusline": true }],\n    "other",\n  ],\n}\n';
    fs.writeFileSync(path.join(dir, "tui.json"), tuiText, "utf8");

    linkPluginFiles(REPO_DIR, dir, "copy");

    const serverAfter = fs.readFileSync(path.join(dir, "opencode.jsonc"), "utf8");
    assert.ok(serverAfter.includes("// user comment"), serverAfter);
    assert.deepEqual(parseJsonTolerant(serverAfter, "opencode.jsonc").plugin, [
      "./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts",
    ]);
    assert.deepEqual(
      parseJsonTolerant(fs.readFileSync(path.join(dir, "tui.json"), "utf8"), "tui.json").plugin,
      [
        [
          "./plugins/oc-go-usage-display-v1/oc-go-usage-display.tsx",
          { sidebar: false, statusline: true },
        ],
        "other",
      ],
    );
  });
});

test("--config-dir without --target expands to opencode and opencode-v2", () => {
  assert.deepEqual(explicitTargets(["--config-dir", "/x"]), ["opencode", "opencode-v2"]);
  assert.deepEqual(explicitTargets(["--config-dir", "/x", "--kilo-config-dir", "/y"]), [
    "opencode",
    "kilo",
    "opencode-v2",
  ]);
  assert.deepEqual(explicitTargetInfo(["--config-dir", "/x"]).explicit, []);
  assert.deepEqual(explicitTargetInfo(["--target", "opencode-v2"]).explicit, ["opencode-v2"]);
  assert.deepEqual(explicitTargetInfo(["--target", "all"]).explicit, []);
});

test("planToggles rejects explicitly named unsupported hosts before any write", () => {
  assert.throws(
    () =>
      planToggles(["opencode", "opencode-v2"], ["opencode-v2"], {
        sidebar: true,
        statusline: null,
      }),
    /do not apply to opencode-v2/,
  );
  assert.throws(
    () => planToggles(["kilo"], ["kilo"], { sidebar: null, statusline: false }),
    /do not apply to kilo/,
  );
  assert.throws(
    () => planToggles(["kilo"], [], { sidebar: true, statusline: null }),
    /require opencode, which is not among the selected hosts/,
  );
  const implicit = planToggles(["opencode", "kilo", "opencode-v2"], [], {
    sidebar: false,
    statusline: null,
  });
  assert.match(implicit.note, /apply to opencode only; not applied to kilo, opencode-v2/);
  assert.equal(implicit.sidebarFor("opencode"), false);
  assert.equal(implicit.sidebarFor("kilo"), null);
  assert.equal(implicit.statuslineFor("opencode-v2"), null);
});

test("empty flag values are rejected by readFlag and parseOptionalToggle", () => {
  assert.throws(() => readFlag(["--config-dir="], "--config-dir"), /empty value for --config-dir/);
  assert.throws(
    () => readFlag(["--config-dir", ""], "--config-dir"),
    /empty value for --config-dir/,
  );
  assert.throws(
    () => parseOptionalToggle(["--sidebar="], "--sidebar"),
    /empty value for --sidebar/,
  );
});

test("opencode config dir honours XDG_CONFIG_HOME and empty env vars mean unset", () => {
  const saved = {
    OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  };
  try {
    delete process.env.OPENCODE_CONFIG_DIR;
    process.env.XDG_CONFIG_HOME = "/tmp/oc-go-xdg-test";
    assert.equal(openCodeDirFromArgv([]), "/tmp/oc-go-xdg-test/opencode");
    process.env.OPENCODE_CONFIG_DIR = "";
    assert.equal(openCodeDirFromArgv([]), "/tmp/oc-go-xdg-test/opencode");
    process.env.OPENCODE_CONFIG_DIR = "/tmp/oc-go-explicit-test";
    assert.equal(openCodeDirFromArgv([]), "/tmp/oc-go-explicit-test");
    assert.equal(
      openCodeDirFromArgv(["--config-dir", "/tmp/oc-go-flag-test"]),
      "/tmp/oc-go-flag-test",
    );
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("an emoji in a comment before the edit does not corrupt the config", () => {
  withTempDir((dir) => {
    const filePath = path.join(dir, "opencode.jsonc");
    const seeded = `{\n  // sum-up \u{1F600} \u{1F525}\n  "plugin": ["other-\u{1F600}"]\n}\n`;
    fs.writeFileSync(filePath, seeded, "utf8");
    const ensured = ensureServerEntry(dir);
    assert.equal(ensured.changed, true);
    const text = fs.readFileSync(filePath, "utf8");
    assert.ok(text.includes("\u{1F600}"), text);
    assert.deepEqual(parseJsonTolerant(text, filePath).plugin, [
      "other-\u{1F600}",
      "./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts",
    ]);
  });
});

test("only ENOENT means missing: symlink loops fail clearly and dangling symlinks still work", () => {
  withTempDir((dir) => {
    const loopA = path.join(dir, "opencode.jsonc");
    const loopB = path.join(dir, "loop-b.jsonc");
    fs.symlinkSync(loopB, loopA);
    fs.symlinkSync(loopA, loopB);
    assert.throws(() => readJsonFile(loopA), /cannot read .*opencode\.jsonc/);
    assert.throws(() => preflightConfigs([{ host: "opencode", configDir: dir }]), /cannot read .*opencode\.jsonc/);
  });
  withTempDir((dir) => {
    const target = path.join(dir, "real", "opencode.jsonc");
    const linkPath = path.join(dir, "opencode.jsonc");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(target, linkPath);
    const ensured = ensureServerEntry(dir);
    assert.equal(ensured.changed, true);
    assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(target, "utf8")).plugin, [
      "./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts",
    ]);
  });
});

test("a directory where a config file belongs fails in preflight naming the file", () => {
  withTempDir((dir) => {
    fs.mkdirSync(path.join(dir, "tui.json"));
    assert.throws(() => preflightConfigs([{ host: "opencode", configDir: dir }]), /cannot read .*tui\.json/);
  });
});

test("legacy tuple shapes are preserved when rewriting flat specs", () => {
  withTempDir((dir) => {
    fs.writeFileSync(
      path.join(dir, "tui.json"),
      JSON.stringify({
        plugin: [["./plugins/oc-go-usage-display.tsx"]],
      }),
      "utf8",
    );
    linkPluginFiles(REPO_DIR, dir, "copy");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "tui.json"), "utf8")).plugin, [
      ["./plugins/oc-go-usage-display-v1/oc-go-usage-display.tsx"],
    ]);
  });
  withTempDir((dir) => {
    fs.writeFileSync(
      path.join(dir, "tui.json"),
      JSON.stringify({ plugin: [["./plugins/oc-go-usage-display.tsx", { sidebar: false }, "extra"]] }),
      "utf8",
    );
    linkPluginFiles(REPO_DIR, dir, "copy");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "tui.json"), "utf8")).plugin, [
      ["./plugins/oc-go-usage-display-v1/oc-go-usage-display.tsx", { sidebar: false }, "extra"],
    ]);
  });
});

test("tui entries match by resolved path and toggle changes merge into existing options", () => {
  withTempDir((dir) => {
    const absolute = path.join(dir, "plugins", "oc-go-usage-display-v1", "oc-go-usage-display.tsx");
    fs.writeFileSync(
      path.join(dir, "tui.json"),
      JSON.stringify({ plugin: [[absolute, { sidebar: true, statusline: true, custom: 7 }], "other"] }),
      "utf8",
    );
    const before = readTuiSelection(dir);
    assert.equal(before.entry, true);
    assert.equal(before.sidebar, true);
    const ensured = ensureTuiEntry(dir, { sidebar: false });
    assert.equal(ensured.entry, true);
    assert.equal(ensured.sidebar, false);
    const plugins = JSON.parse(fs.readFileSync(path.join(dir, "tui.json"), "utf8")).plugin;
    assert.equal(plugins.length, 2);
    assert.deepEqual(plugins[0], [
      "./plugins/oc-go-usage-display-v1/oc-go-usage-display.tsx",
      { sidebar: false, statusline: true, custom: 7 },
    ]);
    assert.equal(plugins[1], "other");
  });
});

test("when only opencode.json exists the entry is added there, not in a new opencode.jsonc", () => {
  withTempDir((dir) => {
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({ plugin: ["other"] }), "utf8");
    const ensured = ensureServerEntry(dir);
    assert.equal(ensured.changed, true);
    assert.equal(fs.existsSync(path.join(dir, "opencode.jsonc")), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "opencode.json"), "utf8")).plugin, [
      "other",
      "./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts",
    ]);
  });
  withTempDir((dir) => {
    linkPluginFiles(REPO_DIR, dir, "copy", "opencode-v2");
    fs.writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({ plugins: ["other"] }), "utf8");
    const ensured = ensureServerEntry(dir, { host: "opencode-v2" });
    assert.equal(ensured.changed, true);
    assert.equal(fs.existsSync(path.join(dir, "opencode.jsonc")), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "opencode.json"), "utf8")).plugins, [
      "other",
      path.join(dir, "plugins", "oc-go-usage-display"),
    ]);
  });
});

test("legacy dedupe across opencode.json and opencode.jsonc keeps one entry with its options", () => {
  withTempDir((dir) => {
    fs.writeFileSync(
      path.join(dir, "opencode.jsonc"),
      JSON.stringify({ plugin: ["./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts"] }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "opencode.json"),
      JSON.stringify({ plugin: [["./plugins/oc-go-usage-display.ts", { keep: true }]] }),
      "utf8",
    );
    linkPluginFiles(REPO_DIR, dir, "copy");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "opencode.jsonc"), "utf8")).plugin, []);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "opencode.json"), "utf8")).plugin, [
      ["./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts", { keep: true }],
    ]);
  });
});

test("a v2-only install warns and skips a tui.json it will not edit instead of failing", () => {
  withTempDir((dir) => {
    const seeded = '{ "plugin": "not-an-array" }\n';
    fs.writeFileSync(path.join(dir, "tui.json"), seeded, "utf8");
    fs.writeFileSync(path.join(dir, "cli.json"), "{ broken json\n", "utf8");
    const warnings = [];
    const originalError = console.error;
    console.error = (...args) => warnings.push(args.join(" "));
    try {
      linkPluginFiles(REPO_DIR, dir, "copy", "opencode-v2");
    } finally {
      console.error = originalError;
    }
    assert.equal(fs.readFileSync(path.join(dir, "tui.json"), "utf8"), seeded);
    assert.equal(fs.readFileSync(path.join(dir, "cli.json"), "utf8"), "{ broken json\n");
    assert.equal(fs.existsSync(path.join(dir, "plugins", "oc-go-usage-display", "index.ts")), true);
    assert.ok(warnings.some((line) => line.includes("warning: skipping legacy repair")), warnings.join("\n"));
  });
});

test("removing one entry keeps neighbouring comments", () => {
  withTempDir((dir) => {
    const filePath = path.join(dir, "opencode.jsonc");
    fs.writeFileSync(
      filePath,
      '{\n  "plugin": [\n    "a",\n    /* keep before */ "./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts", // keep after\n    "b"\n  ]\n}\n',
      "utf8",
    );
    const removed = removeServerEntry(dir);
    assert.equal(removed.changed, true);
    const text = fs.readFileSync(filePath, "utf8");
    assert.ok(text.includes("/* keep before */"), text);
    assert.ok(text.includes("// keep after"), text);
    assert.deepEqual(parseJsonTolerant(text, filePath).plugin, ["a", "b"]);
  });
});

test("comma errors are rejected with the file untouched", () => {
  for (const seeded of [
    '{\n  "plugin": [,]\n}\n',
    '{\n  "plugin": [, "a"]\n}\n',
    '{\n  "plugin": ["a",, "b"]\n}\n',
  ]) {
    withTempDir((dir) => {
      const filePath = path.join(dir, "opencode.jsonc");
      fs.writeFileSync(filePath, seeded, "utf8");
      assert.throws(() => ensureServerEntry(dir), /cannot parse .*opencode\.jsonc/);
      assert.equal(fs.readFileSync(filePath, "utf8"), seeded);
    });
  }
});

test("unrelated duplicate top-level keys are fine; only the edited key must be unique", () => {
  withTempDir((dir) => {
    const filePath = path.join(dir, "opencode.jsonc");
    fs.writeFileSync(filePath, '{\n  "a": 1,\n  "a": 2,\n  "plugin": ["other"]\n}\n', "utf8");
    const ensured = ensureServerEntry(dir);
    assert.equal(ensured.changed, true);
    const parsed = parseJsonTolerant(fs.readFileSync(filePath, "utf8"), filePath);
    assert.equal(parsed.a, 2);
    assert.deepEqual(parsed.plugin, ["other", "./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts"]);
  });
});

test("status targets from --config-dir are not forced", () => {
  assert.equal(resolveStatusTargets(["--config-dir", "/x"]), null);
  assert.equal(resolveStatusTargets([]), null);
  assert.deepEqual(resolveStatusTargets(["--target", "opencode"]), ["opencode"]);
  assert.deepEqual(resolveStatusTargets(["--target", "all"]), ["opencode", "kilo", "opencode-v2"]);
});

test("a record-form tui.json entry keeps its form, extra fields and options", () => {
  const tmp = makeTempDir();
  try {
    const file = path.join(tmp.dir, "tui.json");
    const spec = path.join(tmp.dir, "plugins", "oc-go-usage-display-v1", "oc-go-usage-display.tsx");
    const entry = { package: spec, options: { sidebar: false, statusline: true, custom: 7 }, extraField: 1 };
    fs.writeFileSync(file, JSON.stringify({ plugin: [entry] }));

    assert.equal(ensureTuiEntry(tmp.dir, {}).changed, false, "a plain ensure has nothing to change");
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, "utf8")).plugin, [entry]);

    ensureTuiEntry(tmp.dir, { statusline: false });
    const [updated, ...rest] = JSON.parse(fs.readFileSync(file, "utf8")).plugin;
    assert.deepStrictEqual(rest, [], "no second entry");
    assert.deepStrictEqual(updated.options, { sidebar: false, statusline: false, custom: 7 });
    assert.equal(updated.extraField, 1);
  } finally {
    tmp.cleanup();
  }
});

test("legacy dedupe inside one file keeps the entry that carries the options", () => {
  const legacy = "./plugins/oc-go-usage-display.tsx";
  const nested = "./plugins/oc-go-usage-display-v1/oc-go-usage-display.tsx";
  for (const plugin of [
    [legacy, [legacy, { sidebar: false }]],
    [nested, [legacy, { sidebar: false }]],
    [path.posix.normalize(nested), [nested, { sidebar: false }]],
  ]) {
    const tmp = makeTempDir();
    try {
      const file = path.join(tmp.dir, "tui.json");
      fs.writeFileSync(file, JSON.stringify({ plugin: [...plugin, "other"] }));
      linkPluginFiles(REPO_DIR, tmp.dir, "copy");
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, "utf8")).plugin, [
        [nested, { sidebar: false }],
        "other",
      ]);
    } finally {
      tmp.cleanup();
    }
  }
});
