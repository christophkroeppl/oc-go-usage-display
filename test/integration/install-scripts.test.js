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
  const srcFile = path.join(repo, "src", "index.ts");
  if (!stale) fs.utimesSync(srcFile, past, past);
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

test("install-dev.sh snapshots and installs into the same dirs when they are given relative", () => {
  const tmp = makeTempDir();
  try {
    // A checkout copy with stubbed gh/bun and a stubbed downloaded CLI, so the
    // script's own path handling is all that runs.
    const checkout = path.join(tmp.dir, "checkout");
    const caller = path.join(tmp.dir, "caller");
    const stubs = path.join(tmp.dir, "stubs");
    const cliDir = path.join(checkout, "node_modules", "oc-go-usage-display", "bin");
    for (const dir of [path.join(checkout, "scripts"), path.join(caller, "cfg"), path.join(caller, "kcfg"), stubs, cliDir]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    for (const file of ["install-dev.sh", "scripts/dev-config-snapshot.sh"]) {
      fs.copyFileSync(path.join(REPO_DIR, file), path.join(checkout, file));
      fs.chmodSync(path.join(checkout, file), 0o755);
    }
    fs.writeFileSync(path.join(caller, "cfg", "opencode.jsonc"), "{}\n");
    for (const name of ["init", "show", "status"]) {
      fs.writeFileSync(
        path.join(cliDir, `oc-go-usage-display-${name}.js`),
        `console.log("${name}-args " + JSON.stringify(process.argv.slice(2)));\n`,
      );
    }
    const stub = (name, body) => fs.writeFileSync(path.join(stubs, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    stub("bun", 'if [ "$1" = install ]; then echo "bun-install $*"; else echo oc-go-usage-display; fi');
    // The running runtime, not whatever version-manager shim `node` resolves to.
    stub("node", `exec '${process.execPath}' "$@"`);
    stub(
      "gh",
      [
        '[ "$1" = run ] || exit 0',
        'while [ $# -gt 0 ]; do [ "$1" = -D ] && out="$2"; shift; done',
        'work="$(mktemp -d)"; mkdir -p "$work/package/dist" "$work/package/bin"',
        'touch "$work/package/dist/index.js" "$work/package/bin/oc-go-usage-display-init.js"',
        'tar -czf "$out/dev.tgz" -C "$work" package; rm -rf "$work"',
      ].join("\n"),
    );

    const env = isolatedEnv(tmp.dir);
    const result = spawnSync(
      "bash",
      [
        path.join(checkout, "install-dev.sh"),
        "--run-id=1",
        "--config-dir=cfg",
        "--kilo-config-dir=kcfg",
        "--backup-dir=backup",
        "--target=all",
      ],
      { cwd: caller, env: { ...env, PATH: `${stubs}:${env.PATH}` }, encoding: "utf8", timeout: 60000 },
    );
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const initArgs = JSON.parse(/^init-args (.*)$/m.exec(result.stdout)[1]);
    const real = fs.realpathSync(caller);
    assert.equal(initArgs[initArgs.indexOf("--config-dir") + 1], path.join(real, "cfg"));
    assert.equal(initArgs[initArgs.indexOf("--kilo-config-dir") + 1], path.join(real, "kcfg"));
    assert.ok(result.stdout.includes(`file:${path.join(real, "tmp-dev", "dev.tgz")}`), result.stdout);
    const snapshot = /^config snapshot: (.*)$/m.exec(result.stdout)[1];
    assert.equal(fs.readFileSync(path.join(snapshot, "files", "opencode.jsonc"), "utf8"), "{}\n");
  } finally {
    tmp.cleanup();
  }
});
