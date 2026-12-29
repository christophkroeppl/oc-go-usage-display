// Integration tier: `scripts/dev-config-snapshot.sh` save/restore round-trip.
//
// Every case drives the real script with explicit tmp `--config-dir` and
// `--backup-dir` flags plus an isolated HOME, so the real
// `~/.config/opencode` is never part of a command. Case (d) additionally
// proves the explicit flags win over HOME/`OPENCODE_CONFIG_DIR` by asserting
// both fake defaults stay empty.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../helpers/tmp.js";

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SNAPSHOT_SCRIPT = path.join(REPO_DIR, "scripts", "dev-config-snapshot.sh");
const RELS = [
  "opencode.jsonc",
  "opencode.json",
  "tui.json",
  "cli.json",
  "plugins/oc-go-usage-display.ts",
  "plugins/oc-go-usage-display.tsx",
  "plugins/oc-go-usage-display-v1/oc-go-usage-display.ts",
  "plugins/oc-go-usage-display-v1/oc-go-usage-display.tsx",
  "plugins/oc-go-usage-display.v2.ts",
  "plugins/oc-go-usage-display.v2.tui.ts",
  "plugins/oc-go-usage-display/index.ts",
  "plugins/oc-go-usage-display/tui.ts",
  "oc-go-usage-display.json",
  "oc-go-usage-display-cache.json",
];

function runSnapshot(args, { env = {} } = {}) {
  const base = { ...process.env };
  // Never inherit an ambient config pointer: each case passes explicit flags.
  delete base.OPENCODE_CONFIG_DIR;
  delete base.KILO_CONFIG_DIR;
  delete base.XDG_CONFIG_HOME;
  const result = spawnSync("bash", [SNAPSHOT_SCRIPT, ...args], {
    env: { ...base, ...env },
    encoding: "utf8",
  });
  return { code: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

// Save always passes explicit tmp flags and returns the printed snapshot dir.
function save(tmp, configDir, env = {}, kiloConfigDir = null) {
  const backupDir = path.join(tmp.dir, "snapshots");
  const args = ["save", "--config-dir", configDir, "--backup-dir", backupDir];
  if (kiloConfigDir !== null) args.push("--kilo-config-dir", kiloConfigDir);
  const result = runSnapshot(args, { env });
  assert.equal(result.code, 0, result.stderr);
  const snapshot = result.stdout.trim().split("\n").at(-1);
  assert.ok(
    snapshot.startsWith(`${backupDir}/`),
    `absolute snapshot path expected, got '${snapshot}'`,
  );
  return snapshot;
}

function restore(snapshot, configDir, env = {}, kiloConfigDir = null) {
  const args = ["restore", "--backup-dir", snapshot, "--config-dir", configDir];
  if (kiloConfigDir !== null) args.push("--kilo-config-dir", kiloConfigDir);
  return runSnapshot(args, { env });
}

function manifest(snapshot) {
  return fs.readFileSync(path.join(snapshot, "manifest"), "utf8").trim().split("\n");
}

test("dev-config-snapshot: fresh config round-trips back to fresh", () => {
  const tmp = makeTempDir();
  try {
    const configDir = path.join(tmp.dir, "config");
    fs.mkdirSync(configDir, { recursive: true });
    const snapshot = save(tmp, configDir, { HOME: path.join(tmp.dir, "home") });

    const lines = manifest(snapshot);
    assert.equal(lines.length, RELS.length, lines.join("\n"));
    assert.deepEqual(
      lines.filter((line) => !line.startsWith("absent\t")),
      [],
      "fresh config has no present entries",
    );

    // Simulate the dev install creating config files after the snapshot.
    fs.mkdirSync(path.join(configDir, "plugins"), { recursive: true });
    fs.writeFileSync(path.join(configDir, "plugins", "oc-go-usage-display.ts"), "// dev server\n");
    fs.writeFileSync(path.join(configDir, "plugins", "oc-go-usage-display.tsx"), "// dev tui\n");
    fs.writeFileSync(path.join(configDir, "oc-go-usage-display.json"), "{}\n");
    fs.writeFileSync(path.join(configDir, "tui.json"), "{}\n");

    const result = restore(snapshot, configDir);
    assert.equal(result.code, 0, result.stderr);
    for (const rel of RELS) {
      assert.equal(fs.existsSync(path.join(configDir, rel)), false, `${rel} must be removed again`);
    }
    assert.equal(
      fs.existsSync(path.join(configDir, "plugins")),
      false,
      "empty plugins/ must be removed",
    );
  } finally {
    tmp.cleanup();
  }
});

test("dev-config-snapshot: file, symlink, and 0600 secret are restored intact", () => {
  const tmp = makeTempDir();
  try {
    const configDir = path.join(tmp.dir, "config");
    const pluginsDir = path.join(configDir, "plugins");
    fs.mkdirSync(pluginsDir, { recursive: true });

    const jsonc = path.join(configDir, "opencode.jsonc");
    fs.writeFileSync(jsonc, '{ "plugin": ["original"] }\n');
    fs.chmodSync(jsonc, 0o640);
    const secret = path.join(configDir, "oc-go-usage-display.json");
    fs.writeFileSync(secret, '{"token":"s3cret"}\n');
    fs.chmodSync(secret, 0o600);
    const linkTarget = path.join(tmp.dir, "served.ts");
    fs.writeFileSync(linkTarget, "export {};\n");
    const tsLink = path.join(pluginsDir, "oc-go-usage-display.ts");
    fs.symlinkSync(linkTarget, tsLink);
    fs.writeFileSync(path.join(pluginsDir, "oc-go-usage-display.tsx"), "// tui\n");

    const snapshot = save(tmp, configDir, { HOME: path.join(tmp.dir, "home") });
    const present = manifest(snapshot).filter((line) => line.startsWith("present\t"));
    assert.equal(present.length, 4, manifest(snapshot).join("\n"));

    // Mutate: overwrite a file, delete the secret, replace the symlink by a file.
    fs.writeFileSync(jsonc, "// mutated\n");
    fs.chmodSync(jsonc, 0o644);
    fs.rmSync(secret);
    fs.rmSync(tsLink);
    fs.writeFileSync(tsLink, "// replaced\n");

    const result = restore(snapshot, configDir);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(fs.readFileSync(jsonc, "utf8"), '{ "plugin": ["original"] }\n');
    assert.equal(fs.statSync(jsonc).mode & 0o777, 0o640, "jsonc mode must be restored");
    assert.equal(fs.readFileSync(secret, "utf8"), '{"token":"s3cret"}\n');
    assert.equal(fs.statSync(secret).mode & 0o777, 0o600, "secret mode must never widen");
    assert.equal(fs.lstatSync(tsLink).isSymbolicLink(), true, "restored as symlink, not a copy");
    assert.equal(fs.readlinkSync(tsLink), linkTarget);
  } finally {
    tmp.cleanup();
  }
});

test("dev-config-snapshot: absent entries stay absent and restore is a no-op", () => {
  const tmp = makeTempDir();
  try {
    const configDir = path.join(tmp.dir, "config");
    fs.mkdirSync(configDir, { recursive: true });
    const snapshot = save(tmp, configDir, { HOME: path.join(tmp.dir, "home") });

    const result = restore(snapshot, configDir);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(fs.readdirSync(configDir).length, 0, "restore must not create absent paths");

    // A second restore over an untouched config is still a clean no-op.
    const again = restore(snapshot, configDir);
    assert.equal(again.code, 0, again.stderr);
  } finally {
    tmp.cleanup();
  }
});

test("dev-config-snapshot: explicit tmp flags never touch the default config dirs", () => {
  const tmp = makeTempDir();
  try {
    const home = path.join(tmp.dir, "home");
    const homeConfig = path.join(home, ".config", "opencode");
    const envConfig = path.join(tmp.dir, "env-config");
    const configDir = path.join(tmp.dir, "config");
    fs.mkdirSync(homeConfig, { recursive: true });
    fs.mkdirSync(envConfig, { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, "opencode.jsonc"), "{}\n");

    const env = { HOME: home, OPENCODE_CONFIG_DIR: envConfig };
    const snapshot = save(tmp, configDir, env);
    assert.ok(
      manifest(snapshot).includes("present\topencode.jsonc"),
      "explicit --config-dir must win over HOME/OPENCODE_CONFIG_DIR",
    );

    fs.rmSync(path.join(configDir, "opencode.jsonc"));
    const result = restore(snapshot, configDir, env);
    assert.equal(result.code, 0, result.stderr);

    assert.equal(
      fs.existsSync(path.join(configDir, "opencode.jsonc")),
      true,
      "explicit dir restored",
    );
    assert.deepEqual(fs.readdirSync(homeConfig), [], "~/.config/opencode must stay untouched");
    assert.deepEqual(fs.readdirSync(envConfig), [], "$OPENCODE_CONFIG_DIR must stay untouched");
  } finally {
    tmp.cleanup();
  }
});

test("dev-config-snapshot: opencode.json and the flat v2 bundles round-trip", () => {
  const tmp = makeTempDir();
  try {
    const configDir = path.join(tmp.dir, "config");
    const pluginsDir = path.join(configDir, "plugins");
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, "opencode.json"), '{ "plugin": ["orig"] }\n');
    fs.writeFileSync(path.join(pluginsDir, "oc-go-usage-display.v2.ts"), "// flat v2 server\n");
    fs.writeFileSync(path.join(pluginsDir, "oc-go-usage-display.v2.tui.ts"), "// flat v2 tui\n");

    const snapshot = save(tmp, configDir, { HOME: path.join(tmp.dir, "home") });
    const present = manifest(snapshot).filter((line) => line.startsWith("present\t"));
    assert.equal(present.length, 3, manifest(snapshot).join("\n"));

    fs.writeFileSync(path.join(configDir, "opencode.json"), "{}\n");
    fs.rmSync(path.join(pluginsDir, "oc-go-usage-display.v2.ts"));
    fs.rmSync(path.join(pluginsDir, "oc-go-usage-display.v2.tui.ts"));

    const result = restore(snapshot, configDir);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(
      fs.readFileSync(path.join(configDir, "opencode.json"), "utf8"),
      '{ "plugin": ["orig"] }\n',
    );
    assert.equal(
      fs.readFileSync(path.join(pluginsDir, "oc-go-usage-display.v2.ts"), "utf8"),
      "// flat v2 server\n",
    );
    assert.equal(
      fs.readFileSync(path.join(pluginsDir, "oc-go-usage-display.v2.tui.ts"), "utf8"),
      "// flat v2 tui\n",
    );
  } finally {
    tmp.cleanup();
  }
});

test("dev-config-snapshot: the kilo root round-trips when its dir is given", () => {
  const tmp = makeTempDir();
  try {
    const configDir = path.join(tmp.dir, "config");
    const kiloDir = path.join(tmp.dir, "kilo-config");
    fs.mkdirSync(configDir, { recursive: true });
    fs.mkdirSync(path.join(kiloDir, "plugins"), { recursive: true });
    fs.writeFileSync(path.join(kiloDir, "kilo.json"), '{ "plugin": ["kilo-orig"] }\n');
    fs.writeFileSync(path.join(kiloDir, "tui.json"), '{ "plugin": ["kilo-tui"] }\n');

    const snapshot = save(tmp, configDir, { HOME: path.join(tmp.dir, "home") }, kiloDir);
    assert.ok(
      manifest(snapshot).includes("present\tkilo/kilo.json"),
      manifest(snapshot).join("\n"),
    );
    assert.ok(manifest(snapshot).includes("absent\tkilo/plugins/oc-go-usage-display.kilo.ts"));
    assert.ok(manifest(snapshot).includes("absent\tkilo/oc-go-usage-display.json"));
    assert.ok(manifest(snapshot).includes("absent\tkilo/oc-go-usage-display-cache.json"));

    fs.writeFileSync(path.join(kiloDir, "kilo.json"), "{}\n");
    fs.rmSync(path.join(kiloDir, "tui.json"));
    fs.writeFileSync(path.join(kiloDir, "plugins", "oc-go-usage-display.kilo.ts"), "// created\n");

    const result = restore(snapshot, configDir, {}, kiloDir);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(
      fs.readFileSync(path.join(kiloDir, "kilo.json"), "utf8"),
      '{ "plugin": ["kilo-orig"] }\n',
    );
    assert.equal(
      fs.readFileSync(path.join(kiloDir, "tui.json"), "utf8"),
      '{ "plugin": ["kilo-tui"] }\n',
    );
    assert.equal(
      fs.existsSync(path.join(kiloDir, "plugins", "oc-go-usage-display.kilo.ts")),
      false,
    );
  } finally {
    tmp.cleanup();
  }
});

test("dev-config-snapshot: a manifest from before kilo entries existed still restores", () => {
  const tmp = makeTempDir();
  try {
    const configDir = path.join(tmp.dir, "config");
    fs.mkdirSync(configDir, { recursive: true });
    const snapshot = path.join(tmp.dir, "old-snapshot");
    fs.mkdirSync(path.join(snapshot, "files"), { recursive: true });
    fs.writeFileSync(path.join(snapshot, "files", "opencode.jsonc"), '{ "plugin": ["old"] }\n');
    fs.writeFileSync(
      path.join(snapshot, "manifest"),
      "present\topencode.jsonc\nabsent\ttui.json\n",
    );
    fs.writeFileSync(path.join(configDir, "opencode.jsonc"), "{}\n");
    fs.writeFileSync(path.join(configDir, "tui.json"), "{}\n");

    const result = restore(snapshot, configDir);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(
      fs.readFileSync(path.join(configDir, "opencode.jsonc"), "utf8"),
      '{ "plugin": ["old"] }\n',
    );
    assert.equal(fs.existsSync(path.join(configDir, "tui.json")), false);
  } finally {
    tmp.cleanup();
  }
});

test("dev-config-snapshot: XDG_CONFIG_HOME is the default opencode root and empty env means unset", () => {
  const tmp = makeTempDir();
  try {
    const xdg = path.join(tmp.dir, "xdg");
    const xdgConfig = path.join(xdg, "opencode");
    fs.mkdirSync(xdgConfig, { recursive: true });
    fs.writeFileSync(path.join(xdgConfig, "opencode.jsonc"), "{}\n");
    const backupDir = path.join(tmp.dir, "snapshots");
    const result = runSnapshot(["save", "--backup-dir", backupDir], {
      env: { HOME: path.join(tmp.dir, "home"), OPENCODE_CONFIG_DIR: "", XDG_CONFIG_HOME: xdg },
    });
    assert.equal(result.code, 0, result.stderr);
    const snapshot = result.stdout.trim().split("\n").at(-1);
    assert.ok(
      manifest(snapshot).includes("present\topencode.jsonc"),
      manifest(snapshot).join("\n"),
    );
  } finally {
    tmp.cleanup();
  }
});

test("dev-config-snapshot: empty flag values are rejected", () => {
  const tmp = makeTempDir();
  try {
    for (const args of [
      ["save", "--config-dir="],
      ["save", "--config-dir", ""],
      ["save", "--kilo-config-dir="],
      ["save", "--backup-dir="],
      ["restore", "--backup-dir="],
      ["save", "--config-dir=--backup-dir"],
    ]) {
      const result = runSnapshot(args, { env: { HOME: path.join(tmp.dir, "home") } });
      assert.equal(result.code, 1, `${args.join(" ")}: ${result.stderr}`);
      assert.match(result.stderr, /requires a value/);
    }
  } finally {
    tmp.cleanup();
  }
});

test("dev-config-snapshot: restore from an old manifest warns about unmanaged known paths and keeps them", () => {
  const tmp = makeTempDir();
  try {
    const configDir = path.join(tmp.dir, "config");
    fs.mkdirSync(configDir, { recursive: true });
    const snapshot = path.join(tmp.dir, "old-snapshot");
    fs.mkdirSync(path.join(snapshot, "files"), { recursive: true });
    fs.writeFileSync(path.join(snapshot, "files", "opencode.jsonc"), '{ "plugin": ["old"] }\n');
    fs.writeFileSync(path.join(snapshot, "manifest"), "present\topencode.jsonc\n");
    fs.writeFileSync(path.join(configDir, "opencode.jsonc"), "{}\n");
    fs.writeFileSync(path.join(configDir, "tui.json"), '{ "plugin": ["keep"] }\n');

    const result = restore(snapshot, configDir);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stderr, /warning: tui\.json exists but is not in the snapshot manifest/);
    assert.equal(fs.readFileSync(path.join(configDir, "tui.json"), "utf8"), '{ "plugin": ["keep"] }\n');
    assert.equal(fs.readFileSync(path.join(configDir, "opencode.jsonc"), "utf8"), '{ "plugin": ["old"] }\n');
  } finally {
    tmp.cleanup();
  }
});

test("dev-config-snapshot: snapshots are private, and a planted default root is refused", () => {
  const tmp = makeTempDir();
  try {
    const configDir = path.join(tmp.dir, "config");
    fs.mkdirSync(configDir);
    fs.writeFileSync(path.join(configDir, "oc-go-usage-display.json"), '{ "secret": "x" }\n', { mode: 0o644 });
    const tmpRoot = path.join(tmp.dir, "shared-tmp");
    fs.mkdirSync(tmpRoot);
    const run = () =>
      spawnSync("bash", ["-c", 'umask 022; exec bash "$@"', "_", SNAPSHOT_SCRIPT, "save", "--config-dir", configDir], {
        env: { PATH: process.env.PATH, HOME: path.join(tmp.dir, "home"), TMPDIR: tmpRoot },
        encoding: "utf8",
      });

    const saved = run();
    assert.equal(saved.status, 0, saved.stderr);
    const snapshot = saved.stdout.trim();
    const root = path.join(tmpRoot, "oc-go-usage-display-backup");
    for (const dir of [root, snapshot, path.join(snapshot, "files")]) {
      assert.equal(fs.statSync(dir).mode & 0o077, 0, `${dir} must not be open to other users`);
    }

    fs.rmSync(root, { recursive: true });
    const elsewhere = path.join(tmp.dir, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, root);
    const refused = run();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /symlinked default backup dir/);
    assert.deepStrictEqual(fs.readdirSync(elsewhere), []);
  } finally {
    tmp.cleanup();
  }
});
