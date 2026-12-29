import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { pathWithBunStub, runNode } from "../helpers/run.js";
import { makeTempDir } from "../helpers/tmp.js";

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const UPDATE_BIN = path.join(REPO_DIR, "bin", "oc-go-usage-display-update.js");
const BUNDLE_NAMES = [
  "oc-go-usage-display.ts",
  "oc-go-usage-display.tsx",
  "oc-go-usage-display.kilo.ts",
  "oc-go-usage-display.kilo.tsx",
  "oc-go-usage-display.v2.ts",
  "oc-go-usage-display.v2.tui.ts",
];

function git(args, cwd, env) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8", timeout: 60000 });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed:\n${result.stderr}`);
  return result;
}

function writeFakeTree(dir, version) {
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "dist", "plugins"), { recursive: true });
  for (const entry of fs.readdirSync(path.join(REPO_DIR, "bin"))) {
    fs.copyFileSync(path.join(REPO_DIR, "bin", entry), path.join(dir, "bin", entry));
  }
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: "fake-update-repo",
      type: "module",
      scripts: { build: "node build.mjs" },
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "build.mjs"),
    [
      'import * as fs from "node:fs";',
      'import * as path from "node:path";',
      'const version = fs.readFileSync(path.join("src", "version.txt"), "utf8").trim();',
      'if (version.includes("FAILBUILD")) process.exit(3);',
      'fs.mkdirSync(path.join("dist", "plugins"), { recursive: true });',
      `for (const name of ${JSON.stringify(BUNDLE_NAMES)}) {`,
      '  fs.writeFileSync(path.join("dist", "plugins", name), "// " + version + "\\n");',
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(path.join(dir, "src", "version.txt"), `${version}\n`, "utf8");
  for (const name of BUNDLE_NAMES) {
    fs.writeFileSync(path.join(dir, "dist", "plugins", name), `// ${version}\n`, "utf8");
  }
}

function makeClone(tmp, env) {
  const origin = path.join(tmp.dir, "origin");
  fs.mkdirSync(origin, { recursive: true });
  writeFakeTree(origin, "v1");
  git(["init", "-b", "main"], origin, env);
  git(["config", "user.email", "test@example.invalid"], origin, env);
  git(["config", "user.name", "Test"], origin, env);
  git(["add", "-A"], origin, env);
  git(["commit", "-m", "v1"], origin, env);
  const work = path.join(tmp.dir, "work");
  git(["clone", origin, work], tmp.dir, env);
  git(["config", "user.email", "test@example.invalid"], work, env);
  git(["config", "user.name", "Test"], work, env);
  return { origin, work };
}

function commitVersion(origin, env, version) {
  fs.writeFileSync(path.join(origin, "src", "version.txt"), `${version}\n`, "utf8");
  git(["add", "-A"], origin, env);
  git(["commit", "-m", version], origin, env);
}

function gitEnv(tmp) {
  return {
    ...process.env,
    HOME: path.join(tmp.dir, "git-home"),
    XDG_CONFIG_HOME: path.join(tmp.dir, "git-xdg-config"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
}

test("update rebuilds after a pull and links the new bundles", () => {
  const tmp = makeTempDir();
  try {
    const env = gitEnv(tmp);
    const { origin, work } = makeClone(tmp, env);
    commitVersion(origin, env, "v2");
    const configDir = path.join(tmp.dir, "config");
    const result = runNode(
      [UPDATE_BIN, "--repo", work, "--target", "opencode", "--config-dir", configDir, "--copy"],
      { root: tmp.dir, cwd: REPO_DIR, env: { PATH: pathWithBunStub(tmp.dir) }, timeout: 120000 },
    );
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /updated from/);
    const installed = path.join(
      configDir,
      "plugins",
      "oc-go-usage-display-v1",
      "oc-go-usage-display.ts",
    );
    assert.equal(fs.readFileSync(installed, "utf8"), "// v2\n");
  } finally {
    tmp.cleanup();
  }
});

test("update fails clearly before linking when the post-pull build fails", () => {
  const tmp = makeTempDir();
  try {
    const env = gitEnv(tmp);
    const { origin, work } = makeClone(tmp, env);
    commitVersion(origin, env, "FAILBUILD");
    const configDir = path.join(tmp.dir, "config");
    const result = runNode(
      [UPDATE_BIN, "--repo", work, "--target", "opencode", "--config-dir", configDir, "--copy"],
      { root: tmp.dir, cwd: REPO_DIR, env: { PATH: pathWithBunStub(tmp.dir) }, timeout: 120000 },
    );
    assert.equal(result.code, 1, `expected exit 1, got ${result.code}: ${result.stdout}`);
    assert.match(result.stderr, /bun run build failed/);
    assert.ok(!result.stdout.includes("updated from"), result.stdout);
    assert.equal(fs.existsSync(path.join(configDir, "plugins")), false);
    assert.equal(fs.existsSync(path.join(configDir, "opencode.jsonc")), false);
  } finally {
    tmp.cleanup();
  }
});
