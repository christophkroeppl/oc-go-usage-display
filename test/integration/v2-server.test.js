// Integration tier: the built opencode v2 server bundle
// (`dist/plugins/oc-go-usage-display.v2.ts`) credential fallback, driven
// through its real `go_usage` tool with `ctx.integration` and `fetch`
// stubbed. Each scenario runs in a child process because the bundle keeps a
// module-level usage cache: a second execute in one process would replay the
// first scenario's snapshot and never reach its credential stub. HOME/XDG
// point at a fresh tmp root per scenario, so no real auth.json is ever read.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const BUNDLE = path.join(REPO_DIR, "dist", "plugins", "oc-go-usage-display.v2.ts");

const CHILD_SCRIPT = `
const scenario = process.env.OC_GO_SCENARIO;
let capturedAuth = null;
globalThis.fetch = async (url, init) => {
  capturedAuth = init?.headers?.Authorization ?? null;
  return {
    ok: true,
    status: 200,
    json: async () => ({
      usage: {
        rolling: { status: "ok", percent: 42 },
        weekly: { status: "ok", percent: 15 },
        monthly: { status: "ok", percent: 61 },
      },
    }),
  };
};
const plugin = (await import(${JSON.stringify(BUNDLE)})).default;
let tool = null;
const ctx = {
  tool: { transform: async (fn) => fn({ add: (candidate) => { tool = candidate; } }) },
  integration: {
    connection: {
      active: async (id) => {
        if (scenario === "go-throws" && id === "opencode-go") throw new Error("integration unavailable");
        return { id };
      },
      resolve: async (connection) => {
        if (connection.id === "opencode-go") {
          if (scenario === "go-throws") throw new Error("unreachable");
          if (scenario === "go-oauth") return { type: "oauth", access: "a", refresh: "r" };
          if (scenario === "go-empty") return { type: "key", key: "   " };
          return { type: "key", key: "go-key" };
        }
        return { type: "key", key: "opencode-key" };
      },
    },
  },
};
await plugin.setup(ctx);
const result = await tool.execute();
console.log("RESULT:" + JSON.stringify({ auth: capturedAuth, content: result.content }));
`;

function runScenario(scenario) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc-go-usage-display-v2-server-"));
  try {
    const env = { ...process.env, OC_GO_SCENARIO: scenario };
    for (const name of ["OPENCODE_OC_GO_MOCK", "OPENCODE_OC_GO_API_KEY", "OPENCODE_OC_GO_AUTH_COOKIE", "OPENCODE_OC_GO_WORKSPACE_ID"]) {
      delete env[name];
    }
    env.HOME = path.join(root, "home");
    env.XDG_CONFIG_HOME = path.join(root, "xdg-config");
    env.XDG_DATA_HOME = path.join(root, "xdg-data");
    env.OPENCODE_CONFIG_DIR = path.join(root, "config");
    for (const dir of ["home", "xdg-config", "xdg-data", "config"]) {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
    }
    const child = spawnSync(process.execPath, ["-e", CHILD_SCRIPT], { encoding: "utf8", env, cwd: REPO_DIR, timeout: 60000 });
    assert.equal(child.status, 0, `scenario ${scenario} child failed:\n${child.stderr}\n${child.stdout}`);
    const line = (child.stdout ?? "").split("\n").find((entry) => entry.startsWith("RESULT:"));
    assert.ok(line, `scenario ${scenario} produced no result:\n${child.stdout}\n${child.stderr}`);
    return JSON.parse(line.slice("RESULT:".length));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("v2 server: a throwing opencode-go integration falls back to the opencode key", { timeout: 30000 }, () => {
  const result = runScenario("go-throws");
  assert.equal(result.auth, "Bearer opencode-key");
  assert.match(result.content, /42%/);
});

test("v2 server: a non-key opencode-go credential falls back to the opencode key", { timeout: 30000 }, () => {
  const result = runScenario("go-oauth");
  assert.equal(result.auth, "Bearer opencode-key");
  assert.match(result.content, /42%/);
});

test("v2 server: an empty opencode-go key falls back to the opencode key", { timeout: 30000 }, () => {
  const result = runScenario("go-empty");
  assert.equal(result.auth, "Bearer opencode-key");
});

test("v2 server: the opencode-go key wins when both integrations hold one", { timeout: 30000 }, () => {
  const result = runScenario("go-key");
  assert.equal(result.auth, "Bearer go-key");
  assert.match(result.content, /42%/);
});
