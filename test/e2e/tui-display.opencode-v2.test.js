// E2E tier: the REAL opencode v2 TUI must display Go usage.
//
// v2 differs from v1 in every input to this test:
//   * the binary is `opencode-v2`;
//   * plugins are discovered as a package directory under
//     `<OPENCODE_CONFIG_DIR>/plugins/<name>/` (`index.ts` + `tui.ts`), not
//     named from `tui.json`/`opencode.jsonc`;
//   * the slot surface paints once at mount and never repaints on a signal,
//     so the panel paints by remounting (see src/v2/tui.tsx);
//   * the sidebar is deliberately absent on the home screen, so the TUI is
//     booted into a session (`--session`) whose id the slot input carries;
//   * submitting a prompt from the home screen races the configured-model
//     catalog: when the prompt lands first, the turn runs under the default
//     model and the plugin's provider gate correctly paints nothing;
//   * the TUI runs `--standalone` (a private server), because the shared
//     background service binds one fixed port per config root and a second TUI
//     in the same container would find it taken.
//
// The plugin is installed through the real `oc-go-usage-display-init` CLI, so
// this exercises the discovery layout the installer writes, not a hand-built
// fixture. Usage is mocked (`OPENCODE_OC_GO_MOCK=1`). The probe session is
// created through the server API with its model pinned to `opencode-go/test`
// and no message is ever sent, so no provider request is made at all -- the
// closed-port `baseURL` below is belt-and-braces, not the mechanism.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { findOpencodeV2Binary, startOpencodeV2Server } from "../helpers/opencode-v2.js";
import { makeConfigDir } from "../helpers/tmp.js";
import { hasTmux, makeTuiEnv, TuiSession } from "../helpers/tui.js";
import * as fakeProvider from "../helpers/fake-provider.js";

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const BINARY = findOpencodeV2Binary();
const SKIP =
  BINARY === null
    ? "opencode-v2 binary not found on PATH (run inside the container image)"
    : hasTmux()
      ? false
      : "tmux not available (run inside the container image)";

const MOCK_STATUSLINE = /Go 5h 42% \| 7d 15% \| 30d 61%\s*(?:·\s*)?resets in 2h5m/;
const MOCK_SIDEBAR = /Go Usage[\s\S]*5h resets in 2h5m[\s\S]*\b5h\b[\s\S]*42%[\s\S]*\b7d\b[\s\S]*15%[\s\S]*\b30d\b[\s\S]*61%[\s\S]*Top Go models/;
const CONSOLE_RECONNECT = /Reconnect OpenCode Console/;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForPainted(session, matcher, { timeoutMs = 180000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pane = session.capture();
    if (CONSOLE_RECONNECT.test(pane)) {
      throw new Error(`v2 session used the default provider\n--- last pane ---\n${pane}`);
    }
    if (matcher(pane)) {
      await sleep(500);
      const confirm = session.capture();
      if (matcher(confirm)) return confirm;
      continue;
    }
    await sleep(500);
  }
  return null;
}

function writeHostConfig(configDir, { provider, model } = {}) {
  const filePath = path.join(configDir, "opencode.jsonc");
  const existing = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, "utf8")) : {};
  const config = {
    ...existing,
    provider: provider ?? {
      "opencode-go": {
        npm: "@ai-sdk/openai-compatible",
        name: "OpenCode Go",
        options: { baseURL: "http://127.0.0.1:9/v1" },
        models: { test: { name: "Go Test" } },
      },
    },
    model: model ?? "opencode-go/test",
  };
  fs.writeFileSync(filePath, `${JSON.stringify(config, null, 2)}\n`);
}

async function createProbeSession({ env }) {
  const server = await startOpencodeV2Server({ binary: BINARY, cwd: REPO_DIR, env, timeoutMs: 60000 });
  try {
    const basic = Buffer.from(`opencode:${server.password}`, "utf8").toString("base64");
    const response = await fetch(`${server.url}/api/session`, {
      method: "POST",
      headers: { Authorization: `Basic ${basic}`, "content-type": "application/json" },
      body: JSON.stringify({
        title: "usage-display-probe",
        model: { id: "test", providerID: "opencode-go" },
      }),
    });
    const body = await response.text();
    assert.ok(response.ok, `session create failed: HTTP ${response.status}: ${body}`);
    const session = JSON.parse(body).data;
    assert.ok(session, `session create returned no session: ${body}`);
    assert.equal(session.model?.providerID, "opencode-go", `probe session model was not pinned: ${body}`);
    assert.equal(session.model?.id, "test", `probe session model was not pinned: ${body}`);
    assert.ok(
      typeof session.id === "string" && session.id.startsWith("ses"),
      `probe session id is malformed: ${body}`,
    );
    return session.id;
  } finally {
    server.stop();
  }
}

test("opencode-v2 TUI displays the mock usage in sidebar and statusline", { skip: SKIP, timeout: 420000 }, async (t) => {
  const tmp = makeConfigDir();
  t.after(() => tmp.cleanup());

  const env = makeTuiEnv({ root: tmp.root, live: false, host: "opencode" });
  const install = spawnSync(
    process.execPath,
    [
      path.join(REPO_DIR, "bin", "oc-go-usage-display-init.js"),
      "--target", "opencode-v2",
      "--repo", REPO_DIR,
      "--config-dir", tmp.configDir,
      "--copy",
    ],
    { encoding: "utf8", env },
  );
  assert.equal(install.status, 0, `init failed:\n${install.stderr}`);
  assert.equal(
    fs.existsSync(path.join(tmp.configDir, "plugins", "oc-go-usage-display", "index.ts")),
    true,
    "init must deploy the discovered server half",
  );
  assert.equal(
    fs.existsSync(path.join(tmp.configDir, "plugins", "oc-go-usage-display", "tui.ts")),
    true,
    "init must deploy the discovered TUI half",
  );
  writeHostConfig(tmp.configDir);
  const sessionId = await createProbeSession({ env });

  // A private server, not the shared background service: two TUIs in one
  // container would otherwise race for the service's fixed port, and the first
  // test's daemon would still hold it when the second boots.
  const session = new TuiSession({
    binary: BINARY,
    args: ["--standalone", "--session", sessionId],
    env,
    cwd: REPO_DIR,
    label: "tui-v2",
  });
  t.after(() => session.stop());
  session.start();

  const screen = await waitForPainted(
    session,
    (pane) => MOCK_STATUSLINE.test(pane) && MOCK_SIDEBAR.test(pane),
  );
  assert.ok(
    screen,
    `v2 TUI did not render both usage surfaces\n--- last pane ---\n${session.capture()}`,
  );

  assert.match(screen, MOCK_SIDEBAR, "sidebar must render the plan rows and model section");
  assert.match(screen, /No model usage yet/, "the probe session has no assistant messages");
  assert.match(screen, MOCK_STATUSLINE, "statusline must render the mock usage line");
});

test("opencode-v2 TUI paints the sidebar again after the usage tick remounts it", { skip: SKIP, timeout: 420000 }, async (t) => {
  const tmp = makeConfigDir();
  t.after(() => tmp.cleanup());

  const env = makeTuiEnv({ root: tmp.root, live: false, host: "opencode" });
  const install = spawnSync(
    process.execPath,
    [
      path.join(REPO_DIR, "bin", "oc-go-usage-display-init.js"),
      "--target", "opencode-v2",
      "--repo", REPO_DIR,
      "--config-dir", tmp.configDir,
      "--copy",
    ],
    { encoding: "utf8", env },
  );
  assert.equal(install.status, 0, `init failed:\n${install.stderr}`);
  writeHostConfig(tmp.configDir);
  const sessionId = await createProbeSession({ env });

  const session = new TuiSession({
    binary: BINARY,
    args: ["--standalone", "--session", sessionId],
    env,
    cwd: REPO_DIR,
    label: "tui-v2-tick",
  });
  t.after(() => session.stop());
  session.start();

  const first = await waitForPainted(
    session,
    (pane) => MOCK_STATUSLINE.test(pane) && /Go Usage/.test(pane),
  );
  assert.ok(first, `first paint did not land\n--- last pane ---\n${session.capture()}`);

  // TICK_MS is 30s: a remount happens on the first tick after mount. Wait one
  // whole tick and require the block to still be there, once (not twice).
  await sleep(35000);
  const after = await waitForPainted(session, (pane) => /Go Usage/.test(pane), { timeoutMs: 30000 });
  assert.ok(after, `sidebar disappeared after a usage tick\n--- last pane ---\n${session.capture()}`);
  assert.equal((after.match(/Go Usage/g) ?? []).length, 1, "the remount must leave exactly one sidebar block");
  assert.match(after, MOCK_STATUSLINE, "statusline must survive the remount");
});

test("opencode-v2 TUI shows real model usage for a session with completed turns", { skip: SKIP, timeout: 900000 }, async (t) => {
  const usageByModel = {
    // Well under v2's default 200k context: a larger turn makes the host compact
    // the session before the second model gets to answer.
    "alpha-heavy": { prompt_tokens: 14_200, completion_tokens: 880, total_tokens: 15_080 },
    "beta-light": { prompt_tokens: 6_100, completion_tokens: 410, total_tokens: 6_510 },
  };
  const tmp = makeConfigDir();
  t.after(() => tmp.cleanup());
  const fake = await fakeProvider.startFakeChatProvider({ usageByModel });
  t.after(async () => fake.stop());

  const env = makeTuiEnv({ root: tmp.root, live: false, host: "opencode" });
  const install = spawnSync(
    process.execPath,
    [
      path.join(REPO_DIR, "bin", "oc-go-usage-display-init.js"),
      "--target", "opencode-v2",
      "--repo", REPO_DIR,
      "--config-dir", tmp.configDir,
      "--copy",
    ],
    { encoding: "utf8", env },
  );
  assert.equal(install.status, 0, `init failed:\n${install.stderr}`);

  const heavy = "opencode-go/alpha-heavy";
  const light = "opencode-go/beta-light";
  writeHostConfig(tmp.configDir, { provider: fake.configFor("opencode-go"), model: heavy });

  const promptEnv = { ...env };
  delete promptEnv.OPENCODE_DISABLE_DEFAULT_PLUGINS;
  delete promptEnv.OPENCODE_DISABLE_MODELS_FETCH;
  const first = await fakeProvider.runHeadlessPrompt({
    binary: BINARY,
    env: promptEnv,
    cwd: REPO_DIR,
    message: "usage display probe",
    model: heavy,
    timeoutMs: 300000,
  });
  const second = await fakeProvider.runHeadlessPrompt({
    binary: BINARY,
    env: promptEnv,
    cwd: REPO_DIR,
    message: "and once more",
    model: light,
    sessionId: first.sessionId,
    timeoutMs: 300000,
  });
  assert.equal(second.sessionId, first.sessionId, "both turns must land in one session");
  for (const model of ["alpha-heavy", "beta-light"]) {
    const calls = fake.requests.filter((request) => request.model === model).length;
    assert.ok(
      calls > 0,
      `the host must have called the fake provider for ${model} (requests: ${JSON.stringify(fake.requests)})\n` +
        `--- opencode-v2 run output ---\n${first.output.slice(-1200)}`,
    );
  }

  const session = new TuiSession({
    binary: BINARY,
    args: ["--standalone", "--session", first.sessionId],
    env,
    cwd: REPO_DIR,
    label: "tui-v2-models",
  });
  t.after(() => session.stop());
  session.start();

  const screen = await waitForPainted(
    session,
    (pane) => MOCK_SIDEBAR.test(pane) && /alpha[^\n]*?beta|beta[^\n]*?alpha/.test(pane),
  );
  assert.ok(screen, `v2 TUI did not render model usage for the completed session\n--- last pane ---\n${session.capture()}`);

  assert.doesNotMatch(screen, /No model usage yet/, "a session with completed turns must not read as empty");
  const mix = /alpha[^\n]*?(\d+)%[^\n]*?beta[^\n]*?(\d+)%/.exec(screen);
  assert.ok(mix, "the collapsed mix line must name both models with their share");
  const heavyShare = Number(mix[1]);
  const lightShare = Number(mix[2]);
  assert.ok(heavyShare > lightShare, `the heavier model must rank first (${heavyShare}% vs ${lightShare}%)`);
  assert.ok(lightShare > 0, "a model with tokens must not read as 0%");
  assert.ok(heavyShare < 100, "the other model's tokens must be counted too");
});
