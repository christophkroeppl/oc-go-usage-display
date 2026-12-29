import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedEnv, pathWithBunStub } from "../helpers/run.js";
import { makeTempDir } from "../helpers/tmp.js";

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const BUNDLE_NAMES = [
  "oc-go-usage-display.ts",
  "oc-go-usage-display.tsx",
  "oc-go-usage-display.kilo.ts",
  "oc-go-usage-display.kilo.tsx",
  "oc-go-usage-display.v2.ts",
  "oc-go-usage-display.v2.tui.ts",
];

function makeFakeRepo(root, { stale = true, buildable = true } = {}) {
  const repo = path.join(root, "repo");
  fs.mkdirSync(path.join(repo, "bin"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(path.join(repo, "dist", "plugins"), { recursive: true });
  fs.copyFileSync(path.join(REPO_DIR, "install.sh"), path.join(repo, "install.sh"));
  for (const entry of fs.readdirSync(path.join(REPO_DIR, "bin"))) {
    fs.copyFileSync(path.join(REPO_DIR, "bin", entry), path.join(repo, "bin", entry));
  }
  fs.writeFileSync(
    path.join(repo, "package.json"),
    JSON.stringify({ name: "fake-repo", type: "module", scripts: { build: "node build.mjs" } }),
    "utf8",
  );
  if (buildable) fs.writeFileSync(path.join(repo, "tsconfig.json"), "{}\n", "utf8");
  fs.writeFileSync(path.join(repo, "src", "index.ts"), "export {};\n", "utf8");
  fs.writeFileSync(path.join(repo, "src", "version.txt"), "built-v2\n", "utf8");
  fs.writeFileSync(
    path.join(repo, "build.mjs"),
    [
      'import * as fs from "node:fs";',
      'import * as path from "node:path";',
      'const version = fs.readFileSync(path.join("src", "version.txt"), "utf8");',
      'fs.writeFileSync("build-marker.txt", version);',
      'fs.mkdirSync(path.join("dist", "plugins"), { recursive: true });',
      `for (const name of ${JSON.stringify(BUNDLE_NAMES)}) {`,
      '  fs.writeFileSync(path.join("dist", "plugins", name), "// " + version);',
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  const past = new Date("2001-01-01T00:00:00Z");
  const now = new Date();
  for (const name of BUNDLE_NAMES) {
    const bundle = path.join(repo, "dist", "plugins", name);
    fs.writeFileSync(bundle, "// stale\n", "utf8");
    if (stale) fs.utimesSync(bundle, past, past);
    else fs.utimesSync(bundle, now, now);
  }
  if (!stale) {
    for (const name of fs.readdirSync(path.join(repo, "src"))) fs.utimesSync(path.join(repo, "src", name), past, past);
  }
  return repo;
}

function runInstallScript(repo, root, args) {
  return spawnSync("bash", [path.join(repo, "install.sh"), ...args], {
    cwd: repo,
    env: isolatedEnv(root, { PATH: pathWithBunStub(root) }),
    encoding: "utf8",
    timeout: 240000,
  });
}

test("install.sh rebuilds when bundles are older than src", () => {
  const tmp = makeTempDir();
  try {
    const repo = makeFakeRepo(tmp.dir, { stale: true });
    const configDir = path.join(tmp.dir, "config");
    const result = runInstallScript(repo, tmp.dir, [
      "--target",
      "opencode",
      "--config-dir",
      configDir,
      "--copy",
    ]);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(fs.readFileSync(path.join(repo, "build-marker.txt"), "utf8"), "built-v2\n");
    const installed = path.join(
      configDir,
      "plugins",
      "oc-go-usage-display-v1",
      "oc-go-usage-display.ts",
    );
    assert.equal(fs.readFileSync(installed, "utf8"), "// built-v2\n");
  } finally {
    tmp.cleanup();
  }
});

test("install.sh keeps shipped bundles when the tree cannot build (tarball path)", () => {
  const tmp = makeTempDir();
  try {
    const repo = makeFakeRepo(tmp.dir, { stale: true, buildable: false });
    const configDir = path.join(tmp.dir, "config");
    const result = runInstallScript(repo, tmp.dir, [
      "--target",
      "opencode",
      "--config-dir",
      configDir,
      "--copy",
    ]);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(fs.existsSync(path.join(repo, "build-marker.txt")), false);
    const installed = path.join(
      configDir,
      "plugins",
      "oc-go-usage-display-v1",
      "oc-go-usage-display.ts",
    );
    assert.equal(fs.readFileSync(installed, "utf8"), "// stale\n");
  } finally {
    tmp.cleanup();
  }
});

test("install.sh does not rebuild fresh bundles", () => {
  const tmp = makeTempDir();
  try {
    const repo = makeFakeRepo(tmp.dir, { stale: false });
    const configDir = path.join(tmp.dir, "config");
    const result = runInstallScript(repo, tmp.dir, [
      "--target",
      "opencode",
      "--config-dir",
      configDir,
      "--copy",
    ]);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(fs.existsSync(path.join(repo, "build-marker.txt")), false);
  } finally {
    tmp.cleanup();
  }
});

test("install.sh --sidebar=0 --statusline=1 works non-interactively against the real repo", () => {
  const tmp = makeTempDir();
  try {
    const configDir = path.join(tmp.dir, "config");
    const result = spawnSync(
      "bash",
      [
        path.join(REPO_DIR, "install.sh"),
        "--sidebar=0",
        "--statusline=1",
        "--config-dir",
        configDir,
        "--copy",
      ],
      { cwd: REPO_DIR, env: isolatedEnv(tmp.dir), encoding: "utf8", input: "", timeout: 60000 },
    );
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /apply to opencode only; not applied to opencode-v2/);
    const tui = JSON.parse(fs.readFileSync(path.join(configDir, "tui.json"), "utf8"));
    assert.deepEqual(tui.plugin[0][1], { sidebar: false, statusline: true });
  } finally {
    tmp.cleanup();
  }
});

test("install.sh and install-dev.sh reject empty flag values before doing anything", () => {
  const tmp = makeTempDir();
  try {
    for (const [script, args] of [
      [path.join(REPO_DIR, "install.sh"), ["--config-dir="]],
      [path.join(REPO_DIR, "install.sh"), ["--config-dir", ""]],
      [path.join(REPO_DIR, "install.sh"), ["--sidebar="]],
      [path.join(REPO_DIR, "install-dev.sh"), ["--config-dir="]],
      [path.join(REPO_DIR, "install-dev.sh"), ["--config-dir", ""]],
      [path.join(REPO_DIR, "install-dev.sh"), ["--kilo-config-dir="]],
      [path.join(REPO_DIR, "install-dev.sh"), ["--target="]],
      [path.join(REPO_DIR, "install-dev.sh"), ["--sidebar", ""]],
      [path.join(REPO_DIR, "install-dev.sh"), ["--config-dir", "   "]],
      [path.join(REPO_DIR, "install-dev.sh"), ["--target=   "]],
      [path.join(REPO_DIR, "install-dev.sh"), ["--branch", "--workflow"]],
      [path.join(REPO_DIR, "install-dev.sh"), ["--sidebar=--statusline=1"]],
    ]) {
      const result = spawnSync("bash", [script, ...args], {
        cwd: tmp.dir,
        env: isolatedEnv(tmp.dir),
        encoding: "utf8",
        timeout: 30000,
      });
      assert.equal(
        result.status,
        1,
        `${path.basename(script)} ${args.join(" ")}: ${result.stdout} ${result.stderr}`,
      );
      assert.match(result.stderr, /empty value|requires a value/);
    }
    assert.equal(fs.existsSync(path.join(tmp.dir, "plugins")), false);
  } finally {
    tmp.cleanup();
  }
});

function writeStub(dir, name, lines) {
  fs.writeFileSync(path.join(dir, name), ["#!/bin/sh", ...lines, ""].join("\n"), { mode: 0o755 });
}

function devInstallFixture(root) {
  const checkout = path.join(root, "checkout");
  const caller = path.join(root, "caller");
  const stubs = path.join(root, "stubs");
  const cliDir = path.join(checkout, "node_modules", "oc-go-usage-display", "bin");
  for (const dir of [path.join(checkout, "scripts"), path.join(caller, "cfg"), path.join(caller, "kcfg"), stubs, cliDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  for (const file of ["install-dev.sh", "scripts/dev-config-snapshot.sh", "scripts/resolve-path.mjs"]) {
    fs.copyFileSync(path.join(REPO_DIR, file), path.join(checkout, file));
    fs.chmodSync(path.join(checkout, file), 0o755);
  }
  fs.writeFileSync(path.join(caller, "cfg", "opencode.jsonc"), "{}\n");
  const report = "JSON.stringify({ args: process.argv.slice(2), env: process.env })";
  for (const name of ["init", "show", "status"]) {
    fs.writeFileSync(path.join(cliDir, `oc-go-usage-display-${name}.js`), `console.log("${name}-ran " + ${report});\n`);
  }
  writeStub(stubs, "bun", ['if [ "$1" = install ]; then echo "bun-install $*"; else echo oc-go-usage-display; fi']);
  writeStub(stubs, "node", [`exec '${process.execPath}' "$@"`]);
  writeStub(stubs, "gh", [
    '[ "$1" = run ] || exit 0',
    'while [ $# -gt 0 ]; do [ "$1" = -D ] && out="$2"; shift; done',
    'work="$(mktemp -d)"; mkdir -p "$work/package/dist" "$work/package/bin"',
    'touch "$work/package/dist/index.js" "$work/package/bin/oc-go-usage-display-init.js"',
    'tar -czf "$out/dev.tgz" -C "$work" package; rm -rf "$work"',
  ]);
  const env = isolatedEnv(root);
  return {
    caller: fs.realpathSync(caller),
    stubs,
    run: (args, extraEnv = {}) =>
      spawnSync("bash", [path.join(checkout, "install-dev.sh"), "--run-id=1", "--backup-dir=backup", "--target=all", ...args], {
        cwd: caller,
        env: { ...env, PATH: `${stubs}:${env.PATH}`, ...extraEnv },
        encoding: "utf8",
        timeout: 60000,
      }),
  };
}

function initRun(result) {
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  return JSON.parse(/^init-ran (.*)$/m.exec(result.stdout)[1]);
}

function snapshotFile(result, name) {
  const snapshot = /^config snapshot: (.*)$/m.exec(result.stdout)[1];
  return fs.readFileSync(path.join(snapshot, "files", name), "utf8");
}

test("install-dev.sh snapshots and installs into the same dirs when the flags are relative", () => {
  const tmp = makeTempDir();
  try {
    const { caller, run } = devInstallFixture(tmp.dir);
    const result = run(["--config-dir=cfg", "--kilo-config-dir=kcfg"]);
    const { args } = initRun(result);
    assert.equal(args[args.indexOf("--config-dir") + 1], path.join(caller, "cfg"));
    assert.equal(args[args.indexOf("--kilo-config-dir") + 1], path.join(caller, "kcfg"));
    assert.ok(result.stdout.includes(`file:${path.join(caller, "tmp-dev", "dev.tgz")}`), result.stdout);
    assert.equal(snapshotFile(result, "opencode.jsonc"), "{}\n");
  } finally {
    tmp.cleanup();
  }
});

test("install-dev.sh snapshots and installs into the same dirs when the env vars are relative", () => {
  const tmp = makeTempDir();
  try {
    const { caller, run } = devInstallFixture(tmp.dir);
    const result = run([], { OPENCODE_CONFIG_DIR: "cfg", KILO_CONFIG_DIR: "kcfg", XDG_CONFIG_HOME: "xdg" });
    const { env } = initRun(result);
    assert.equal(env.OPENCODE_CONFIG_DIR, path.join(caller, "cfg"));
    assert.equal(env.KILO_CONFIG_DIR, path.join(caller, "kcfg"));
    assert.equal(env.XDG_CONFIG_HOME, path.join(caller, "xdg"));
    assert.equal(snapshotFile(result, "opencode.jsonc"), "{}\n");
  } finally {
    tmp.cleanup();
  }
});

test("install-dev.sh --clean refuses a --dir that reaches the current directory through a symlink", () => {
  const tmp = makeTempDir();
  try {
    const { caller, run } = devInstallFixture(tmp.dir);
    const elsewhere = path.join(tmp.dir, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(path.join(caller, "cfg"), path.join(elsewhere, "link"));
    const result = run(["--clean", "--dir=../elsewhere/link/.."]);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /refusing --dir that is the current directory/);
    assert.equal(fs.readFileSync(path.join(caller, "cfg", "opencode.jsonc"), "utf8"), "{}\n");
  } finally {
    tmp.cleanup();
  }
});

for (const [label, args, extraEnv] of [
  ["a config flag", ["--config-dir=cfg"], {}],
  ["a config env var", [], { OPENCODE_CONFIG_DIR: "cfg" }],
  ["the temp root", ["--clean", "--dir=kcfg"], { TMPDIR: "cfg" }],
]) {
  test(`install-dev.sh stops before changing anything when ${label} cannot be resolved`, () => {
    const tmp = makeTempDir();
    try {
      const { caller, stubs, run } = devInstallFixture(tmp.dir);
      fs.writeFileSync(path.join(caller, "kcfg", "keep"), "");
      writeStub(stubs, "node", ['[ "$2" = cfg ] && exit 1', `exec '${process.execPath}' "$@"`]);
      const result = run(args, extraEnv);
      assert.notEqual(result.status, 0, result.stdout);
      assert.doesNotMatch(result.stdout, /init-ran|config snapshot/);
      assert.ok(fs.existsSync(path.join(caller, "kcfg", "keep")));
    } finally {
      tmp.cleanup();
    }
  });
}

test("resolve-path.mjs follows symlinks before applying ..", () => {
  const tmp = makeTempDir();
  try {
    const root = fs.realpathSync(tmp.dir);
    fs.mkdirSync(path.join(root, "deep", "nested"), { recursive: true });
    fs.symlinkSync(path.join(root, "deep", "nested"), path.join(root, "link"));
    fs.symlinkSync("deep/missing", path.join(root, "dangling"));
    fs.symlinkSync("loop", path.join(root, "loop"));
    const resolve = (input) =>
      spawnSync(process.execPath, [path.join(REPO_DIR, "scripts", "resolve-path.mjs"), input], {
        cwd: root,
        env: isolatedEnv(tmp.dir),
        encoding: "utf8",
        timeout: 30000,
      });
    for (const [input, expected] of [
      [".", root],
      ["/", "/"],
      ["/..", "/"],
      ["new/dir", path.join(root, "new", "dir")],
      ["with space", path.join(root, "with space")],
      ["link", path.join(root, "deep", "nested")],
      ["link/../x", path.join(root, "deep", "x")],
      ["dangling/x", path.join(root, "deep", "missing", "x")],
    ]) {
      const result = resolve(input);
      assert.equal(result.stdout, `${expected}\n`, `${input}: ${result.stderr}`);
    }
    for (const input of ["", "loop"]) {
      const result = resolve(input);
      assert.notEqual(result.status, 0, input);
      assert.equal(result.stdout, "");
    }
  } finally {
    tmp.cleanup();
  }
});
