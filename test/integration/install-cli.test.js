// Integration tier: end-to-end bin CLI flow in a hermetic env.
//
// For both install modes the suite drives the real bins through
// `init -> show --json -> status -> remove` and asserts the config entries,
// exit codes, and link semantics. `test/helpers/run.js` forces HOME/XDG/...
// inside a mkdtemp root and `OPENCODE_OC_GO_MOCK=1`, so the real
// `~/.config/opencode` is never touched and no network call is made.
//
// The second half pins the CLI contract: an unrecognized positional errors out
// instead of installing, a piped run neither prompts nor hangs, and a TTY run
// asks before it writes (once even when only one host is available).
//
// Requires a prior `bun run build`: the bins serve dist/plugins/*.

import { spawn } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { makeConfigDir } from "../helpers/tmp.js";
import { isolatedEnv, runNode, runOnPty, scriptBinary } from "../helpers/run.js";

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SERVED_SERVER = path.join(REPO_DIR, "dist", "plugins", "oc-go-usage-display.ts");
const SERVED_TUI = path.join(REPO_DIR, "dist", "plugins", "oc-go-usage-display.tsx");
const INIT_BIN = path.join(REPO_DIR, "bin", "oc-go-usage-display-init.js");

function runCli(name, args, root, env = {}) {
  return runNode([path.join(REPO_DIR, "bin", name), ...args], { root, cwd: REPO_DIR, env });
}

function assertNoDanglingSymlinks(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      assert.doesNotThrow(() => fs.statSync(full), `dangling symlink: ${full}`);
    } else if (entry.isDirectory()) {
      assertNoDanglingSymlinks(full);
    }
  }
}

test("install-cli init fails cleanly when the plugin bundle is missing", () => {
  const tmp = makeConfigDir();
  try {
    // A repo-shaped tree (bins, no dist/plugins) reproduces the missing-bundle
    // path without touching the real repo's build output.
    const fakeRepo = path.join(tmp.root, "repo");
    fs.mkdirSync(path.join(fakeRepo, "bin"), { recursive: true });
    for (const entry of fs.readdirSync(path.join(REPO_DIR, "bin"))) {
      fs.copyFileSync(path.join(REPO_DIR, "bin", entry), path.join(fakeRepo, "bin", entry));
    }

    const result = runNode(
      [
        path.join(fakeRepo, "bin", "oc-go-usage-display-init.js"),
        "--repo",
        fakeRepo,
        "--config-dir",
        tmp.configDir,
      ],
      { root: tmp.root, cwd: REPO_DIR },
    );

    assert.equal(result.code, 1, `expected exit 1, got ${result.code}: ${result.stderr}`);
    assert.match(result.stderr, /^oc-go-usage-display: /m);
    assert.ok(
      !result.stderr.includes("Error:"),
      `stderr must not contain a stack: ${result.stderr}`,
    );
    assert.ok(!/\n\s+at /.test(result.stderr), `stderr must not contain frames: ${result.stderr}`);
    // Fail-fast: nothing was registered before the bundle check.
    assert.equal(fs.existsSync(path.join(tmp.configDir, "opencode.jsonc")), false);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli kilo target installs only the kilo layout", () => {
  const tmp = makeConfigDir();
  try {
    const { root } = tmp;
    const kiloConfigDir = path.join(root, "kilo-config");
    const installedServer = path.join(kiloConfigDir, "plugins", "oc-go-usage-display.kilo.ts");
    const installedTui = path.join(kiloConfigDir, "plugins", "oc-go-usage-display.kilo.tsx");

    const init = runCli(
      "oc-go-usage-display-init.js",
      ["--repo", REPO_DIR, "--kilo-config-dir", kiloConfigDir, "--copy"],
      root,
    );
    assert.equal(init.code, 0, init.stderr);
    assert.equal(fs.lstatSync(installedServer).isFile(), true);
    assert.equal(fs.lstatSync(installedTui).isFile(), true);
    // The kilo target never touches the opencode config, and registers
    // absolute plugin paths (Kilo ignores `./...` relative specs).
    assert.equal(fs.existsSync(path.join(tmp.configDir, "opencode.jsonc")), false);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(kiloConfigDir, "kilo.json"), "utf8")).plugin,
      [path.join(kiloConfigDir, "plugins", "oc-go-usage-display.kilo.ts")],
    );
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(kiloConfigDir, "tui.json"), "utf8")).plugin,
      [path.join(kiloConfigDir, "plugins", "oc-go-usage-display.kilo.tsx")],
    );

    const status = runCli(
      "oc-go-usage-display-status.js",
      ["--repo", REPO_DIR, "--kilo-config-dir", kiloConfigDir],
      root,
    );
    assert.equal(status.code, 0, status.stderr || status.stdout);

    const remove = runCli(
      "oc-go-usage-display-remove.js",
      ["--kilo-config-dir", kiloConfigDir],
      root,
    );
    assert.equal(remove.code, 0, remove.stderr);
    assert.equal(fs.existsSync(installedServer), false);
    assert.equal(fs.existsSync(installedTui), false);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli --target all installs all hosts, remove clears all", () => {
  const tmp = makeConfigDir();
  try {
    const { root, configDir } = tmp;
    const kiloConfigDir = path.join(root, "kilo-config");
    const init = runCli(
      "oc-go-usage-display-init.js",
      ["--repo", REPO_DIR, "--target", "all", "--copy"],
      root,
      { KILO_CONFIG_DIR: kiloConfigDir },
    );
    assert.equal(init.code, 0, init.stderr);

    for (const file of [
      path.join(configDir, "plugins", "oc-go-usage-display-v1", "oc-go-usage-display.ts"),
      path.join(configDir, "plugins", "oc-go-usage-display-v1", "oc-go-usage-display.tsx"),
      path.join(configDir, "plugins", "oc-go-usage-display", "index.ts"),
      path.join(configDir, "plugins", "oc-go-usage-display", "tui.ts"),
      path.join(kiloConfigDir, "plugins", "oc-go-usage-display.kilo.ts"),
      path.join(kiloConfigDir, "plugins", "oc-go-usage-display.kilo.tsx"),
    ]) {
      assert.equal(fs.existsSync(file), true, `missing ${file}`);
    }
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(configDir, "opencode.jsonc"), "utf8")).plugins,
      [path.join(configDir, "plugins", "oc-go-usage-display")],
    );

    const remove = runCli("oc-go-usage-display-remove.js", ["--target", "all"], root, {
      KILO_CONFIG_DIR: kiloConfigDir,
    });
    assert.equal(remove.code, 0, remove.stderr);
    assert.equal(
      fs.existsSync(path.join(kiloConfigDir, "plugins", "oc-go-usage-display.kilo.ts")),
      false,
    );
    assert.equal(
      fs.existsSync(
        path.join(configDir, "plugins", "oc-go-usage-display-v1", "oc-go-usage-display.ts"),
      ),
      false,
    );
    assert.equal(
      fs.existsSync(path.join(configDir, "plugins", "oc-go-usage-display", "index.ts")),
      false,
    );
    assert.equal(
      fs.existsSync(path.join(configDir, "plugins", "oc-go-usage-display", "tui.ts")),
      false,
    );
    assert.equal(fs.existsSync(path.join(configDir, "plugins", "oc-go-usage-display")), false);
  } finally {
    tmp.cleanup();
  }
});

for (const mode of ["copy", "symlink"]) {
  test(`install-cli ${mode}: init -> show --json -> status -> remove`, () => {
    const tmp = makeConfigDir();
    try {
      const { root, configDir } = tmp;
      const installedServer = path.join(
        configDir,
        "plugins",
        "oc-go-usage-display-v1",
        "oc-go-usage-display.ts",
      );
      const installedTui = path.join(
        configDir,
        "plugins",
        "oc-go-usage-display-v1",
        "oc-go-usage-display.tsx",
      );

      const init = runCli(
        "oc-go-usage-display-init.js",
        ["--repo", REPO_DIR, "--config-dir", configDir, `--${mode}`],
        root,
      );
      assert.equal(init.code, 0, init.stderr);

      assertNoDanglingSymlinks(configDir);
      if (mode === "copy") {
        assert.equal(fs.lstatSync(installedServer).isFile(), true);
        assert.equal(fs.lstatSync(installedServer).isSymbolicLink(), false);
        assert.equal(fs.lstatSync(installedTui).isFile(), true);
        assert.equal(fs.lstatSync(installedTui).isSymbolicLink(), false);
      } else {
        assert.equal(fs.lstatSync(installedServer).isSymbolicLink(), true);
        assert.equal(fs.realpathSync(installedServer), SERVED_SERVER);
        assert.equal(fs.lstatSync(installedTui).isSymbolicLink(), true);
        assert.equal(fs.realpathSync(installedTui), SERVED_TUI);
      }

      const show = runCli(
        "oc-go-usage-display-show.js",
        ["--repo", REPO_DIR, "--config-dir", configDir, "--json"],
        root,
      );
      assert.equal(show.code, 0, show.stderr);
      const report = JSON.parse(show.stdout);
      assert.equal(report.server.entry, true, JSON.stringify(report.server));
      assert.equal(report.tui.entry, true, JSON.stringify(report.tui));

      const status = runCli(
        "oc-go-usage-display-status.js",
        ["--repo", REPO_DIR, "--config-dir", configDir],
        root,
      );
      assert.equal(status.code, 0, status.stderr || status.stdout);

      const remove = runCli("oc-go-usage-display-remove.js", ["--config-dir", configDir], root);
      assert.equal(remove.code, 0, remove.stderr);
      assert.equal(fs.existsSync(installedServer), false);
      assert.equal(fs.existsSync(installedTui), false);

      const after = runCli(
        "oc-go-usage-display-show.js",
        ["--repo", REPO_DIR, "--config-dir", configDir, "--json"],
        root,
      );
      assert.equal(after.code, 0, after.stderr);
      const afterReport = JSON.parse(after.stdout);
      assert.equal(afterReport.server.entry, false, JSON.stringify(afterReport.server));
      assert.equal(afterReport.tui.entry, false, JSON.stringify(afterReport.tui));
      assert.equal(afterReport.server.state, "missing");
      assert.equal(afterReport.tui.state, "missing");
    } finally {
      tmp.cleanup();
    }
  });
}

// --- CLI contract: fail closed, never hang, always ask a human ---

const NO_PTY =
  scriptBinary() === null ? "script (util-linux) is unavailable; cannot allocate a pty" : false;

// Every host config the isolated env can resolve, so "nothing was installed"
// can be asserted without listing five paths per test.
function installedConfigs(root) {
  return [
    path.join(root, "config", "opencode.jsonc"),
    path.join(root, "config", "tui.json"),
    path.join(root, "kilo-config", "kilo.json"),
    path.join(root, "kilo-config", "tui.json"),
  ];
}

function assertNothingInstalled(root, label) {
  for (const file of installedConfigs(root)) {
    assert.equal(fs.existsSync(file), false, `${label}: must not have written ${file}`);
  }
}

// A TTY prompt carries SGR codes, so structural assertions read the same
// transcript with them removed.
function plain(text) {
  return text.replace(/\u001B\[[0-9;]*m/g, "");
}

test("install-cli rejects an unrecognized positional instead of installing", () => {
  const tmp = makeConfigDir();
  try {
    // `init status` used to be read as "install": a full --copy install into
    // the real config of whichever host happened to be detected.
    const result = runNode([INIT_BIN, "--repo", REPO_DIR, "status", "--copy"], {
      root: tmp.root,
      cwd: REPO_DIR,
      timeout: 60000,
    });
    assert.equal(result.code, 1, `expected exit 1, got ${result.code}: ${result.stderr}`);
    assert.match(result.stderr, /oc-go-usage-display: unexpected argument "status"/);
    assert.match(result.stderr, /run "oc-go-usage-display-status" instead/);
    assert.ok(
      !result.stderr.includes("installed from"),
      `must not have installed: ${result.stdout}`,
    );
    assertNothingInstalled(tmp.root, "init status");
  } finally {
    tmp.cleanup();
  }
});

test("install-cli rejects a positional on every bin and installs nothing", () => {
  const tmp = makeConfigDir();
  try {
    // A copy install first, so "nothing was removed" is a real assertion.
    const seed = runNode([INIT_BIN, "--repo", REPO_DIR, "--target", "all", "--copy"], {
      root: tmp.root,
      cwd: REPO_DIR,
      timeout: 60000,
    });
    assert.equal(seed.code, 0, seed.stderr);
    const before = fs.readFileSync(path.join(tmp.root, "config", "opencode.jsonc"), "utf8");

    for (const name of ["init", "remove", "show", "status", "update"]) {
      const result = runNode(
        [path.join(REPO_DIR, "bin", `oc-go-usage-display-${name}.js`), "bogus"],
        {
          root: tmp.root,
          cwd: REPO_DIR,
          timeout: 60000,
        },
      );
      assert.equal(
        result.code,
        1,
        `${name} bogus must exit 1, got ${result.code}: ${result.stderr}`,
      );
      assert.match(result.stderr, /oc-go-usage-display: unexpected argument "bogus"/);
      assert.match(result.stderr, /takes flags only|takes:/);
      assert.equal(
        fs.readFileSync(path.join(tmp.root, "config", "opencode.jsonc"), "utf8"),
        before,
        `${name} bogus must not have changed the config`,
      );
    }
  } finally {
    tmp.cleanup();
  }
});

test("install-cli --help prints usage, installs nothing, and exits 0", () => {
  const tmp = makeConfigDir();
  try {
    // `--help` used to be swallowed as an unrecognized flag and fall through to
    // a full install, which is how a curious invocation overwrote a config.
    for (const name of ["init", "remove", "show", "status", "update"]) {
      const result = runNode(
        [path.join(REPO_DIR, "bin", `oc-go-usage-display-${name}.js`), "--help"],
        {
          root: tmp.root,
          cwd: REPO_DIR,
          timeout: 60000,
        },
      );
      assert.equal(result.code, 0, `${name} --help: ${result.stderr}`);
      assert.match(result.stdout, new RegExp(`^usage: oc-go-usage-display-${name} \\[flags\\]`));
      assert.match(result.stdout, /flags with a value:/);
    }
    assertNothingInstalled(tmp.root, "--help");
  } finally {
    tmp.cleanup();
  }
});

test("install-cli non-TTY runs install every host, never prompts, and cannot hang", () => {
  const tmp = makeConfigDir();
  try {
    // stdin is a closed pipe here, so any prompt would either hang or consume
    // nothing: the timeout turns a regression into a signal, not a stuck suite.
    const result = runNode([INIT_BIN, "--repo", REPO_DIR, "--copy"], {
      root: tmp.root,
      cwd: REPO_DIR,
      input: "1\n",
      timeout: 60000,
    });
    assert.equal(result.signal, null, `init was killed (hung on a prompt?): ${result.stderr}`);
    assert.equal(result.code, 0, result.stderr);
    assert.ok(
      !result.stdout.includes("which host(s)?"),
      `must not prompt without a TTY: ${result.stdout}`,
    );
    for (const file of [
      path.join(tmp.root, "config", "plugins", "oc-go-usage-display-v1", "oc-go-usage-display.ts"),
      path.join(tmp.root, "config", "plugins", "oc-go-usage-display-v1", "oc-go-usage-display.tsx"),
      path.join(tmp.root, "config", "plugins", "oc-go-usage-display", "index.ts"),
      path.join(tmp.root, "config", "plugins", "oc-go-usage-display", "tui.ts"),
      path.join(tmp.root, "kilo-config", "plugins", "oc-go-usage-display.kilo.ts"),
      path.join(tmp.root, "kilo-config", "plugins", "oc-go-usage-display.kilo.tsx"),
    ]) {
      assert.equal(
        fs.existsSync(file),
        true,
        `non-TTY default must install every host, missing ${file}`,
      );
    }
  } finally {
    tmp.cleanup();
  }
});

test(
  "install-cli a TTY user is asked, and Enter installs only the on-PATH host",
  { skip: NO_PTY },
  () => {
    const tmp = makeConfigDir();
    try {
      // An empty PATH plus a stub opencode leaves exactly one host available, the
      // case that used to install silently. HOME/XDG stay inside the tmp root, and
      // no --config-dir is passed so the prompt really decides.
      const stubDir = path.join(tmp.root, "stub-bin");
      fs.mkdirSync(stubDir, { recursive: true });
      fs.writeFileSync(path.join(stubDir, "opencode"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

      const result = runOnPty(process.execPath, [INIT_BIN, "--repo", REPO_DIR, "--copy"], {
        root: tmp.root,
        cwd: REPO_DIR,
        env: { PATH: stubDir },
        input: "\n",
        timeout: 60000,
      });
      assert.equal(result.code, 0, result.stderr);
      assert.match(plain(result.stdout), /1\) opencode/);
      assert.match(plain(result.stdout), /2\) kilo {2}\(binary not on PATH\)/);
      assert.match(plain(result.stdout), /3\) opencode-v2\s+\(binary not on PATH\)/);
      assert.match(plain(result.stdout), /Install for \[1\]/);
      // Enter is the default: the on-PATH host only. Kilo was offered, never
      // preselected, so nothing of kilo's was written.
      assert.equal(fs.existsSync(path.join(tmp.root, "config", "opencode.jsonc")), true);
      assert.equal(fs.existsSync(path.join(tmp.root, "kilo-config", "kilo.json")), false);
    } finally {
      tmp.cleanup();
    }
  },
);

test("install-cli a struck-through host is still selectable by number", { skip: NO_PTY }, () => {
  const tmp = makeConfigDir();
  try {
    const stubDir = path.join(tmp.root, "stub-bin");
    fs.mkdirSync(stubDir, { recursive: true });
    fs.writeFileSync(path.join(stubDir, "opencode"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

    const result = runOnPty(process.execPath, [INIT_BIN, "--repo", REPO_DIR, "--copy"], {
      root: tmp.root,
      cwd: REPO_DIR,
      env: { PATH: stubDir },
      input: "2\n",
      timeout: 60000,
    });
    assert.equal(result.code, 0, result.stderr);
    // A host with no binary on PATH stays choosable: pre-installing config for
    // an app you have not installed yet is a legitimate reason.
    assert.match(plain(result.stdout), /binary not on PATH/);
    assert.equal(fs.existsSync(path.join(tmp.root, "kilo-config", "kilo.json")), true);
    assert.equal(fs.existsSync(path.join(tmp.root, "config", "opencode.jsonc")), false);
  } finally {
    tmp.cleanup();
  }
});

test(
  "install-cli strike-through ANSI reaches a TTY and stays out of a pipe",
  { skip: NO_PTY },
  () => {
    const tmp = makeConfigDir();
    try {
      const stubDir = path.join(tmp.root, "stub-bin");
      fs.mkdirSync(stubDir, { recursive: true });
      fs.writeFileSync(path.join(stubDir, "opencode"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const args = [INIT_BIN, "--repo", REPO_DIR, "--copy"];
      const ptyEnv = { PATH: stubDir, NO_COLOR: "" };

      const onTty = runOnPty(process.execPath, args, {
        root: tmp.root,
        cwd: REPO_DIR,
        env: ptyEnv,
        input: "1\n",
      });
      assert.equal(onTty.code, 0, onTty.stderr);
      assert.ok(
        onTty.stdout.includes("\u001B[9m"),
        `a TTY prompt should strike the unavailable host: ${JSON.stringify(onTty.stdout)}`,
      );

      // Same command, no pty: the prompt is not printed at all, so a captured
      // transcript can never contain escape codes.
      const piped = runNode(args, { root: tmp.root, cwd: REPO_DIR, env: ptyEnv, timeout: 60000 });
      assert.equal(piped.code, 0, piped.stderr);
      assert.ok(
        !piped.stdout.includes("\u001B"),
        `a pipe must stay plain: ${JSON.stringify(piped.stdout)}`,
      );

      // NO_COLOR wins over the TTY, so a CI pty gets plain text too.
      const noColor = runOnPty(process.execPath, args, {
        root: tmp.root,
        cwd: REPO_DIR,
        env: { ...ptyEnv, NO_COLOR: "1" },
        input: "1\n",
      });
      assert.equal(noColor.code, 0, noColor.stderr);
      assert.ok(
        !noColor.stdout.includes("\u001B"),
        `NO_COLOR must suppress ANSI: ${JSON.stringify(noColor.stdout)}`,
      );
    } finally {
      tmp.cleanup();
    }
  },
);

test("install-cli --target short-circuits the prompt even on a TTY", { skip: NO_PTY }, () => {
  const tmp = makeConfigDir();
  try {
    const result = runOnPty(
      process.execPath,
      [INIT_BIN, "--repo", REPO_DIR, "--target", "kilo", "--copy"],
      {
        root: tmp.root,
        cwd: REPO_DIR,
        env: { PATH: path.join(tmp.root, "stub-bin") },
        input: "",
        timeout: 60000,
      },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.ok(
      !result.stdout.includes("which host(s)?"),
      `explicit --target must not prompt: ${result.stdout}`,
    );
    assert.equal(fs.existsSync(path.join(tmp.root, "kilo-config", "kilo.json")), true);
    assert.equal(fs.existsSync(path.join(tmp.root, "config", "opencode.jsonc")), false);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli a broken second-host config leaves the first host untouched", () => {
  const tmp = makeConfigDir();
  try {
    const kiloConfigDir = path.join(tmp.root, "kilo-config");
    fs.mkdirSync(kiloConfigDir, { recursive: true });
    const broken = path.join(kiloConfigDir, "kilo.json");
    fs.writeFileSync(broken, "{ not json\n", "utf8");

    const result = runNode([INIT_BIN, "--repo", REPO_DIR, "--target", "all", "--copy"], {
      root: tmp.root,
      cwd: REPO_DIR,
      timeout: 60000,
    });
    assert.equal(
      result.code,
      1,
      `expected exit 1, got ${result.code}: ${result.stdout} ${result.stderr}`,
    );
    assert.match(result.stderr, /cannot parse .*kilo\.json/);
    assert.equal(fs.readFileSync(broken, "utf8"), "{ not json\n");
    assert.equal(fs.existsSync(path.join(tmp.root, "config", "opencode.jsonc")), false);
    assert.equal(fs.existsSync(path.join(tmp.root, "config", "plugins")), false);
    assert.equal(fs.existsSync(path.join(tmp.root, "kilo-config", "plugins")), false);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli --sidebar with an explicitly named opencode-v2 is rejected before any write", () => {
  const tmp = makeConfigDir();
  try {
    const result = runNode(
      [INIT_BIN, "--repo", REPO_DIR, "--target", "opencode-v2", "--sidebar=1", "--copy"],
      {
        root: tmp.root,
        cwd: REPO_DIR,
        timeout: 60000,
      },
    );
    assert.equal(result.code, 1, `expected exit 1, got ${result.code}: ${result.stdout}`);
    assert.match(result.stderr, /do not apply to opencode-v2/);
    assertNothingInstalled(tmp.root, "explicit v2 toggles");
    assert.equal(fs.existsSync(path.join(tmp.root, "config", "plugins")), false);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli --sidebar with opencode,kilo explicitly named is rejected before any write", () => {
  const tmp = makeConfigDir();
  try {
    const result = runNode(
      [INIT_BIN, "--repo", REPO_DIR, "--target", "opencode,kilo", "--statusline=0", "--copy"],
      { root: tmp.root, cwd: REPO_DIR, timeout: 60000 },
    );
    assert.equal(result.code, 1, `expected exit 1, got ${result.code}: ${result.stdout}`);
    assert.match(result.stderr, /do not apply to kilo/);
    assertNothingInstalled(tmp.root, "explicit kilo toggles");
    assert.equal(fs.existsSync(path.join(tmp.root, "config", "plugins")), false);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli --sidebar under --target all applies to opencode v1 only and says so", () => {
  const tmp = makeConfigDir();
  try {
    const result = runNode(
      [INIT_BIN, "--repo", REPO_DIR, "--target", "all", "--sidebar=0", "--statusline=1", "--copy"],
      { root: tmp.root, cwd: REPO_DIR, timeout: 60000 },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.match(
      result.stdout,
      /--sidebar\/--statusline apply to opencode only; not applied to kilo, opencode-v2/,
    );
    const tui = JSON.parse(fs.readFileSync(path.join(tmp.root, "config", "tui.json"), "utf8"));
    assert.deepEqual(tui.plugin, [
      [
        "./plugins/oc-go-usage-display-v1/oc-go-usage-display.tsx",
        { sidebar: false, statusline: true },
      ],
    ]);
    assert.equal(
      fs.existsSync(path.join(tmp.root, "config", "plugins", "oc-go-usage-display", "index.ts")),
      true,
    );
    assert.equal(fs.existsSync(path.join(tmp.root, "kilo-config", "kilo.json")), true);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli --sidebar with no opencode v1 selected is rejected before any write", () => {
  const tmp = makeConfigDir();
  try {
    const kiloConfigDir = path.join(tmp.root, "kilo-config");
    const result = runNode(
      [INIT_BIN, "--repo", REPO_DIR, "--kilo-config-dir", kiloConfigDir, "--sidebar=1", "--copy"],
      { root: tmp.root, cwd: REPO_DIR, timeout: 60000 },
    );
    assert.equal(result.code, 1, `expected exit 1, got ${result.code}: ${result.stdout}`);
    assert.match(result.stderr, /require opencode, which is not among the selected hosts/);
    assert.equal(fs.existsSync(path.join(kiloConfigDir, "kilo.json")), false);
    assert.equal(fs.existsSync(path.join(kiloConfigDir, "plugins")), false);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli --config-dir installs both opencode flavours, and remove clears both", () => {
  const tmp = makeConfigDir();
  try {
    const init = runNode([INIT_BIN, "--repo", REPO_DIR, "--config-dir", tmp.configDir, "--copy"], {
      root: tmp.root,
      cwd: REPO_DIR,
      timeout: 60000,
    });
    assert.equal(init.code, 0, init.stderr);
    assert.equal(
      fs.existsSync(
        path.join(tmp.configDir, "plugins", "oc-go-usage-display-v1", "oc-go-usage-display.ts"),
      ),
      true,
    );
    assert.equal(
      fs.existsSync(path.join(tmp.configDir, "plugins", "oc-go-usage-display", "index.ts")),
      true,
    );
    const config = JSON.parse(fs.readFileSync(path.join(tmp.configDir, "opencode.jsonc"), "utf8"));
    assert.deepEqual(config.plugin, ["./plugins/oc-go-usage-display-v1/oc-go-usage-display.ts"]);
    assert.deepEqual(config.plugins, [path.join(tmp.configDir, "plugins", "oc-go-usage-display")]);

    const removed = runNode(
      [path.join(REPO_DIR, "bin", "oc-go-usage-display-remove.js"), "--config-dir", tmp.configDir],
      { root: tmp.root, cwd: REPO_DIR, timeout: 60000 },
    );
    assert.equal(removed.code, 0, removed.stderr);
    assert.equal(
      fs.existsSync(path.join(tmp.configDir, "plugins", "oc-go-usage-display", "index.ts")),
      false,
    );
    const after = JSON.parse(fs.readFileSync(path.join(tmp.configDir, "opencode.jsonc"), "utf8"));
    assert.deepEqual(after.plugin, []);
    assert.deepEqual(after.plugins, []);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli empty flag values are rejected and write nothing into the cwd", () => {
  const tmp = makeConfigDir();
  try {
    for (const args of [["--config-dir="], ["--config-dir", ""], ["--sidebar="]]) {
      const result = runNode([INIT_BIN, "--repo", REPO_DIR, ...args, "--copy"], {
        root: tmp.root,
        cwd: tmp.root,
        timeout: 60000,
      });
      assert.equal(
        result.code,
        1,
        `${args.join(" ")} must exit 1, got ${result.code}: ${result.stdout}`,
      );
      assert.match(result.stderr, /empty value for --/);
    }
    assert.equal(fs.existsSync(path.join(tmp.root, "plugins")), false);
    assert.equal(fs.existsSync(path.join(tmp.root, "opencode.jsonc")), false);
    assertNothingInstalled(tmp.root, "empty flag values");
  } finally {
    tmp.cleanup();
  }
});

test("install-cli EOF at the TTY prompt cancels with zero writes", { skip: NO_PTY }, () => {
  const tmp = makeConfigDir();
  try {
    const result = runOnPty(process.execPath, [INIT_BIN, "--repo", REPO_DIR, "--copy"], {
      root: tmp.root,
      cwd: REPO_DIR,
      input: "",
      timeout: 60000,
    });
    assert.notEqual(
      result.code,
      0,
      `EOF must cancel, transcript: ${result.stdout} ${result.stderr}`,
    );
    assert.match(`${result.stdout} ${result.stderr}`, /cancelled/);
    assertNothingInstalled(tmp.root, "EOF cancel");
    assert.equal(fs.existsSync(path.join(tmp.root, "config", "plugins")), false);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli Ctrl-C at the TTY prompt cancels with zero writes", { skip: NO_PTY }, () => {
  const tmp = makeConfigDir();
  try {
    const result = runOnPty(process.execPath, [INIT_BIN, "--repo", REPO_DIR, "--copy"], {
      root: tmp.root,
      cwd: REPO_DIR,
      input: "\u0003",
      timeout: 60000,
    });
    assert.notEqual(
      result.code,
      0,
      `Ctrl-C must cancel, transcript: ${result.stdout} ${result.stderr}`,
    );
    assertNothingInstalled(tmp.root, "Ctrl-C cancel");
    assert.equal(fs.existsSync(path.join(tmp.root, "config", "plugins")), false);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli a prompted choice applies toggles to opencode v1 only", { skip: NO_PTY }, () => {
  const tmp = makeConfigDir();
  try {
    const stubDir = path.join(tmp.root, "stub-bin");
    fs.mkdirSync(stubDir, { recursive: true });
    for (const name of ["opencode", "kilo"]) {
      fs.writeFileSync(path.join(stubDir, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    }
    const result = runOnPty(
      process.execPath,
      [INIT_BIN, "--repo", REPO_DIR, "--copy", "--sidebar=0"],
      {
        root: tmp.root,
        cwd: REPO_DIR,
        env: { PATH: stubDir },
        input: "1,2\n",
        timeout: 60000,
      },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /apply to opencode only; not applied to kilo/);
    const tui = JSON.parse(fs.readFileSync(path.join(tmp.root, "config", "tui.json"), "utf8"));
    assert.equal(tui.plugin[0][1].sidebar, false);
    assert.equal(fs.existsSync(path.join(tmp.root, "kilo-config", "kilo.json")), true);
  } finally {
    tmp.cleanup();
  }
});

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

test("install-cli a delayed TTY answer picks the non-default host", { skip: NO_PTY }, async () => {
  const tmp = makeConfigDir();
  const script = scriptBinary();
  try {
    const stubDir = path.join(tmp.root, "stub-bin");
    fs.mkdirSync(stubDir, { recursive: true });
    fs.writeFileSync(path.join(stubDir, "opencode"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const shellCommand = [process.execPath, INIT_BIN, "--repo", REPO_DIR, "--copy"]
      .map(shQuote)
      .join(" ");
    const child = spawn(script, ["-qec", shellCommand, "/dev/null"], {
      cwd: REPO_DIR,
      env: isolatedEnv(tmp.root, { PATH: stubDir }),
    });
    let stdout = "";
    let exited = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stdout += chunk;
    });
    const done = new Promise((resolve) => {
      child.once("close", (code) => {
        exited = true;
        resolve(code);
      });
    });
    const timer = setTimeout(() => {
      assert.equal(exited, false, "init must still be waiting for the answer");
      child.stdin.write("2\n");
    }, 600);
    const code = await done;
    clearTimeout(timer);
    assert.equal(code, 0, stdout);
    assert.match(stdout.replace(/\r\n/g, "\n"), /Install for \[1\]/);
    assert.equal(fs.existsSync(path.join(tmp.root, "kilo-config", "kilo.json")), true);
    assert.equal(fs.existsSync(path.join(tmp.root, "config", "opencode.jsonc")), false);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli status --config-dir passes on a healthy v1-only install", () => {
  const tmp = makeConfigDir();
  try {
    const init = runNode([INIT_BIN, "--repo", REPO_DIR, "--target", "opencode", "--config-dir", tmp.configDir, "--copy"], {
      root: tmp.root,
      cwd: REPO_DIR,
      timeout: 60000,
    });
    assert.equal(init.code, 0, init.stderr);
    const status = runNode(
      [path.join(REPO_DIR, "bin", "oc-go-usage-display-status.js"), "--config-dir", tmp.configDir],
      { root: tmp.root, cwd: REPO_DIR, timeout: 60000 },
    );
    assert.equal(status.code, 0, `${status.stdout}\n${status.stderr}`);
    assert.match(status.stdout, /targets: opencode\)/);
    assert.ok(!status.stdout.includes("opencode-v2"), status.stdout);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli status --config-dir on an empty dir fails with a clear message", () => {
  const tmp = makeConfigDir();
  try {
    const status = runNode(
      [path.join(REPO_DIR, "bin", "oc-go-usage-display-status.js"), "--config-dir", tmp.configDir],
      { root: tmp.root, cwd: REPO_DIR, timeout: 60000 },
    );
    assert.equal(status.code, 1, `expected exit 1, got ${status.code}: ${status.stdout}`);
    assert.match(status.stderr, /no installed plugin found for the hosts selected by --config-dir/);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli remove warns and skips an unrelated broken cli.json", () => {
  const tmp = makeConfigDir();
  try {
    const init = runNode([INIT_BIN, "--repo", REPO_DIR, "--target", "opencode-v2", "--config-dir", tmp.configDir, "--copy"], {
      root: tmp.root,
      cwd: REPO_DIR,
      timeout: 60000,
    });
    assert.equal(init.code, 0, init.stderr);
    const cliPath = path.join(tmp.configDir, "cli.json");
    fs.writeFileSync(cliPath, "{ broken and unrelated\n", "utf8");

    const remove = runNode(
      [path.join(REPO_DIR, "bin", "oc-go-usage-display-remove.js"), "--config-dir", tmp.configDir],
      { root: tmp.root, cwd: REPO_DIR, timeout: 60000 },
    );
    assert.equal(remove.code, 0, `${remove.stdout}\n${remove.stderr}`);
    assert.match(`${remove.stdout}\n${remove.stderr}`, /warning: skipping .*cli\.json/);
    assert.equal(fs.readFileSync(cliPath, "utf8"), "{ broken and unrelated\n");
    assert.equal(fs.existsSync(path.join(tmp.configDir, "plugins", "oc-go-usage-display", "index.ts")), false);
    const config = JSON.parse(fs.readFileSync(path.join(tmp.configDir, "opencode.jsonc"), "utf8"));
    assert.deepEqual(config.plugins, []);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli remove aborts before any change when a broken config mentions the plugin", () => {
  const tmp = makeConfigDir();
  try {
    const init = runNode([INIT_BIN, "--repo", REPO_DIR, "--target", "opencode-v2", "--config-dir", tmp.configDir, "--copy"], {
      root: tmp.root,
      cwd: REPO_DIR,
      timeout: 60000,
    });
    assert.equal(init.code, 0, init.stderr);
    fs.writeFileSync(path.join(tmp.configDir, "cli.json"), "{ broken oc-go-usage-display\n", "utf8");

    const remove = runNode(
      [path.join(REPO_DIR, "bin", "oc-go-usage-display-remove.js"), "--config-dir", tmp.configDir],
      { root: tmp.root, cwd: REPO_DIR, timeout: 60000 },
    );
    assert.equal(remove.code, 1, `expected exit 1, got ${remove.code}: ${remove.stdout}`);
    assert.match(remove.stderr, /cannot parse .*cli\.json/);
    assert.equal(fs.existsSync(path.join(tmp.configDir, "plugins", "oc-go-usage-display", "index.ts")), true);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli v2-only init survives a tui.json it will not edit", () => {
  const tmp = makeConfigDir();
  try {
    const seeded = '{ "plugin": "not-an-array" }\n';
    fs.writeFileSync(path.join(tmp.configDir, "tui.json"), seeded, "utf8");
    const init = runNode([INIT_BIN, "--repo", REPO_DIR, "--target", "opencode-v2", "--config-dir", tmp.configDir, "--copy"], {
      root: tmp.root,
      cwd: REPO_DIR,
      timeout: 60000,
    });
    assert.equal(init.code, 0, `${init.stdout}\n${init.stderr}`);
    assert.match(`${init.stdout}\n${init.stderr}`, /warning: skipping legacy repair/);
    assert.equal(fs.readFileSync(path.join(tmp.configDir, "tui.json"), "utf8"), seeded);
    assert.equal(fs.existsSync(path.join(tmp.configDir, "plugins", "oc-go-usage-display", "index.ts")), true);
  } finally {
    tmp.cleanup();
  }
});

test("install-cli an unreadable must-edit config fails preflight before any write", () => {
  const tmp = makeConfigDir();
  try {
    fs.mkdirSync(path.join(tmp.configDir, "tui.json"));
    const init = runNode([INIT_BIN, "--repo", REPO_DIR, "--target", "opencode", "--config-dir", tmp.configDir, "--copy"], {
      root: tmp.root,
      cwd: REPO_DIR,
      timeout: 60000,
    });
    assert.equal(init.code, 1, `expected exit 1, got ${init.code}: ${init.stdout}`);
    assert.match(init.stderr, /cannot read .*tui\.json/);
    assert.equal(fs.existsSync(path.join(tmp.configDir, "opencode.jsonc")), false);
    assert.equal(fs.existsSync(path.join(tmp.configDir, "plugins")), false);
  } finally {
    tmp.cleanup();
  }
});
