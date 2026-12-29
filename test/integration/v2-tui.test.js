// Integration tier: the built opencode v2 TUI bundle
// (`dist/plugins/oc-go-usage-display.v2.tui.ts`) against a faithful stub `ctx`.
//
// The stub models the host surfaces the bundle actually uses: `storage.memory`
// as `[storeObject, setter]` (the store is an object, not a function),
// `ctx.theme` as a mutable ResolvedTheme of Color-like objects, `ctx.data`
// session messages + a `listen` event source, and `ctx.ui.slot` claims whose
// `render(input)` is called the way the host calls it -- once per claim mount
// with the slot input. The `@opentui/solid` jsx runtime is mocked to return
// element descriptors instead of touching a renderer, so a render's props
// (weights, theme, expanded, onToggle) are observable without a PTY: a claim
// that renders nothing returns null, a claim that renders returns its
// descriptor. Requires a prior `bun run build`; run via `bun test` (the
// mock.module below is bun-only), like the rest of the integration tier
// through scripts/run-test-files.mjs.

import { mock } from "bun:test";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

mock.module("@opentui/solid/jsx-runtime", () => {
  const jsx = (type, props = {}) => ({ __element: true, type, props });
  return {
    jsx,
    jsxs: jsx,
    jsxDEV: jsx,
    Fragment: (props) => props?.children ?? null,
  };
});

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "oc-go-usage-display-v2-tui-"));
process.env.OPENCODE_OC_GO_MOCK = "1";
process.env.HOME = path.join(ROOT, "home");
process.env.XDG_CONFIG_HOME = path.join(ROOT, "xdg-config");
process.env.XDG_DATA_HOME = path.join(ROOT, "xdg-data");
process.env.OPENCODE_CONFIG_DIR = path.join(ROOT, "config");
for (const dir of ["home", "xdg-config", "xdg-data", "config"]) {
  fs.mkdirSync(path.join(ROOT, dir), { recursive: true });
}
process.on("exit", () => fs.rmSync(ROOT, { recursive: true, force: true }));

const plugin = (await import("../../dist/plugins/oc-go-usage-display.v2.tui.ts")).default;

const SIDEBAR = "sidebar.content";
const STATUSLINE = "prompt.footer.status";

class FakeColor {
  constructor(hex, ints) {
    this.hex = hex;
    this._ints = ints;
  }
  toInts() {
    return this._ints;
  }
  equals(other) {
    return other instanceof FakeColor && other.hex === this.hex;
  }
  toString() {
    return this.hex;
  }
}

const colour = (hex) =>
  new FakeColor(hex, [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255]);
const makeTheme = (baseHex = "#ffffff") => ({
  text: { base: colour(baseHex), muted: colour("#888888"), feedback: { error: { base: colour("#ff0000") } } },
  background: { base: colour("#000000"), raised: { base: colour("#111111") } },
});

const v2Message = (id, modelID, providerID = "opencode-go", tokens = { input: 100, output: 10 }) => ({
  id,
  sessionID: "ses_go",
  type: "assistant",
  model: { id: modelID, providerID },
  cost: 0.1,
  tokens,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, { timeoutMs = 5000 } = {}) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (predicate()) return true;
    await sleep(25);
  }
  return predicate();
}

function freezeClock() {
  const realNow = Date.now;
  const fixed = Math.floor(realNow() / 30000) * 30000 + 1000;
  Date.now = () => fixed;
  return () => {
    Date.now = realNow;
  };
}

function makeStub({ messagesBySession = {}, storeSeed = {}, theme = makeTheme() } = {}) {
  const store = { ...storeSeed };
  const claims = [];
  let listener = null;
  let currentTheme = theme;
  const ctx = {
    storage: {
      memory: () => [store, (mutate) => mutate(store)],
    },
    get theme() {
      return currentTheme;
    },
    set theme(next) {
      currentTheme = next;
    },
    options: {},
    client: { credential: { list: async () => [] } },
    data: {
      listen(handler) {
        listener = handler;
        return () => {
          if (listener === handler) listener = null;
        };
      },
      session: {
        message: { list: (sessionID) => messagesBySession[sessionID] ?? [] },
        get: (sessionID) => sessions[sessionID],
      },
    },
    ui: {
      slot(claim) {
        const record = { ...claim, disposed: false };
        claims.push(record);
        return () => {
          record.disposed = true;
        };
      },
    },
  };
  const sessions = {};
  const claimsFor = (append) => claims.filter((claim) => claim.append === append);
  const latest = (append) => claimsFor(append).at(-1);
  const fire = () => listener?.({});
  const renderLatest = (append, input) => latest(append)?.render(input) ?? null;
  return { ctx, store, claims, claimsFor, latest, fire, renderLatest, messagesBySession, sessions };
}

async function startStub(options) {
  const stub = makeStub(options);
  const cleanup = plugin.setup(stub.ctx);
  assert.equal(typeof cleanup, "function", "v2 setup must return a cleanup");
  const ready = await waitFor(() => stub.latest(SIDEBAR) !== undefined || stub.latest(STATUSLINE) !== undefined);
  assert.ok(ready, "the first paint must register a claim");
  return { ...stub, cleanup };
}

const GO_MESSAGES = () => [v2Message("m1", "mimo-v2.6-pro")];

test("v2: no session in the slot input renders nothing, and opening a Go session brings the claim back", { timeout: 30000 }, async () => {
  const stub = await startStub({ messagesBySession: { ses_go: GO_MESSAGES() } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    assert.equal(stub.renderLatest(SIDEBAR, {}), null, "sidebar renders nothing without a slot sessionID");
    assert.equal(stub.renderLatest(STATUSLINE, {}), null, "statusline renders nothing at home");

    const sidebarClaims = stub.claimsFor(SIDEBAR).length;
    assert.equal(
      stub.renderLatest(SIDEBAR, { sessionID: "ses_go" }),
      null,
      "a claim painted for no session cannot render another session's precomputed panel",
    );
    assert.ok(
      await waitFor(() => stub.claimsFor(SIDEBAR).length > sidebarClaims),
      "seeing a new session must schedule a repaint that registers a fresh claim",
    );
    const element = stub.renderLatest(SIDEBAR, { sessionID: "ses_go" });
    assert.ok(element?.__element, "the fresh claim renders the sidebar for its session");
    assert.equal(element.props.weights.models.length, 1, "weights are computed from the v2 messages at paint time, not deferred to render");
    assert.equal(element.props.weights.models[0].modelID, "mimo-v2.6-pro");

    assert.equal(stub.renderLatest(SIDEBAR, {}), null, "leaving the session renders nothing again, remembered session notwithstanding");
    assert.equal(stub.renderLatest(STATUSLINE, {}), null, "the statusline leaves the home screen with the session");
    assert.ok(
      stub.renderLatest(SIDEBAR, { sessionID: "ses_go" })?.__element,
      "returning to the same session renders again",
    );
    assert.ok(stub.renderLatest(STATUSLINE, { sessionID: "ses_go" })?.__element, "the statusline returns with the session");
  } finally {
    stub.cleanup();
  }
});

test("v2: a message change repaints while the models section is expanded", { timeout: 30000 }, async () => {
  const messages = GO_MESSAGES();
  const stub = await startStub({ messagesBySession: { ses_go: messages } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    stub.renderLatest(SIDEBAR, { sessionID: "ses_go" });
    await waitFor(() => stub.renderLatest(SIDEBAR, { sessionID: "ses_go" })?.__element === true);
    const expandedElement = stub.renderLatest(SIDEBAR, { sessionID: "ses_go" });
    assert.equal(expandedElement?.props?.expanded, false);
    expandedElement.props.onToggle();
    const toggled = stub.renderLatest(SIDEBAR, { sessionID: "ses_go" });
    assert.equal(toggled?.props?.expanded, true, "the toggle expanded the section");

    const claimsBefore = stub.claimsFor(SIDEBAR).length;
    messages.push(v2Message("m2", "qwen3-max", "opencode-go", { input: 500, output: 10 }));
    stub.fire();
    assert.ok(
      await waitFor(() => stub.claimsFor(SIDEBAR).length > claimsBefore),
      "a new assistant message must repaint the expanded sidebar within the same tick bucket",
    );
    const after = stub.renderLatest(SIDEBAR, { sessionID: "ses_go" });
    assert.equal(after?.props?.expanded, true, "the repaint keeps the section expanded");
    assert.deepStrictEqual(
      after.props.weights.models.map((model) => model.modelID),
      ["qwen3-max", "mimo-v2.6-pro"],
      "the repainted claim carries the new weights",
    );
  } finally {
    stub.cleanup();
  }
});

test("v2: a message change repaints the collapsed sidebar in the same tick bucket", { timeout: 30000 }, async () => {
  const restoreClock = freezeClock();
  const messages = GO_MESSAGES();
  const stub = await startStub({ messagesBySession: { ses_go: messages } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    stub.renderLatest(SIDEBAR, { sessionID: "ses_go" });
    await waitFor(() => stub.renderLatest(SIDEBAR, { sessionID: "ses_go" })?.__element === true);
    stub.fire();
    await sleep(900);
    const claimsBefore = stub.claimsFor(SIDEBAR).length;
    messages.push(v2Message("m2", "qwen3-max"));
    stub.fire();
    assert.ok(
      await waitFor(() => stub.claimsFor(SIDEBAR).length > claimsBefore),
      "the weights digest must change the repaint key when a message lands",
    );
  } finally {
    restoreClock();
    stub.cleanup();
  }
});

test("v2: a provider switch in the same session repaints the statusline", { timeout: 30000 }, async () => {
  const restoreClock = freezeClock();
  const messages = GO_MESSAGES();
  const stub = await startStub({ messagesBySession: { ses_go: messages } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    stub.renderLatest(SIDEBAR, { sessionID: "ses_go" });
    await waitFor(() => stub.renderLatest(STATUSLINE, { sessionID: "ses_go" })?.__element === true);
    stub.fire();
    await sleep(900);
    const claimsBefore = stub.claimsFor(STATUSLINE).length;
    messages.splice(0, messages.length, v2Message("m9", "other-model", "some-other-provider"));
    stub.fire();
    assert.ok(
      await waitFor(() => stub.claimsFor(STATUSLINE).length > claimsBefore),
      "the provider must be part of the statusline repaint key",
    );
    assert.equal(
      stub.renderLatest(STATUSLINE, { sessionID: "ses_go" }),
      null,
      "the statusline folds away once the session runs on a non-Go provider",
    );
  } finally {
    restoreClock();
    stub.cleanup();
  }
});

test("v2: a changed theme colour forces a repaint; freshly allocated equal colours do not", { timeout: 30000 }, async () => {
  const stub = await startStub({ messagesBySession: { ses_go: GO_MESSAGES() } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    stub.renderLatest(SIDEBAR, { sessionID: "ses_go" });
    await waitFor(() => stub.renderLatest(SIDEBAR, { sessionID: "ses_go" })?.__element === true);
    const claimsBefore = stub.claimsFor(SIDEBAR).length;

    stub.ctx.theme = makeTheme("#ffffff");
    stub.fire();
    await sleep(900);
    assert.equal(stub.claimsFor(SIDEBAR).length, claimsBefore, "equal colours in fresh objects must not repaint");

    stub.ctx.theme = makeTheme("#ff0000");
    stub.fire();
    assert.ok(
      await waitFor(() => stub.claimsFor(SIDEBAR).length > claimsBefore),
      "a changed used colour must force a repaint",
    );
    const element = stub.renderLatest(SIDEBAR, { sessionID: "ses_go" });
    assert.equal(element?.props?.theme?.current?.text?.hex, "#ff0000", "the repaint paints with the new theme");
  } finally {
    stub.cleanup();
  }
});

test("v2: sparse events debounce, continuous events still repaint within the maximum wait", { timeout: 30000 }, async () => {
  const messages = GO_MESSAGES();
  const stub = await startStub({ messagesBySession: { ses_go: messages } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    stub.renderLatest(SIDEBAR, { sessionID: "ses_go" });
    await waitFor(() => stub.renderLatest(SIDEBAR, { sessionID: "ses_go" })?.__element === true);

    const sparseBefore = stub.claimsFor(SIDEBAR).length;
    messages.push(v2Message("m_sparse", "sparse-model"));
    stub.fire();
    await sleep(150);
    assert.equal(stub.claimsFor(SIDEBAR).length, sparseBefore, "a sparse event waits out the debounce");
    assert.ok(
      await waitFor(() => stub.claimsFor(SIDEBAR).length > sparseBefore),
      "and then repaints",
    );

    const burstBefore = stub.claimsFor(SIDEBAR).length;
    messages.push(v2Message("m_burst", "burst-model"));
    const started = Date.now();
    let repaintedAt = null;
    while (Date.now() - started < 4000) {
      stub.fire();
      if (stub.claimsFor(SIDEBAR).length > burstBefore) {
        repaintedAt = Date.now() - started;
        break;
      }
      await sleep(100);
    }
    assert.ok(repaintedAt !== null, "continuous events must not starve the repaint");
    assert.ok(repaintedAt <= 2600, `the maximum wait must cap the debounce (repainted after ${repaintedAt}ms)`);
  } finally {
    stub.cleanup();
  }
});

test("v2: OPENCODE_OC_GO_SIDEBAR=0 and OPENCODE_OC_GO_STATUSLINE=0 hide their surfaces", { timeout: 30000 }, async () => {
  for (const [name, hidden] of [["OPENCODE_OC_GO_SIDEBAR", SIDEBAR], ["OPENCODE_OC_GO_STATUSLINE", STATUSLINE]]) {
    process.env[name] = "0";
    try {
      const stub = await startStub({ messagesBySession: { ses_go: GO_MESSAGES() } });
      try {
        assert.equal(stub.claimsFor(hidden).length, 0, `${name}=0 must never register ${hidden}`);
        const other = hidden === SIDEBAR ? STATUSLINE : SIDEBAR;
        assert.ok(stub.claimsFor(other).length >= 1, `the other surface still registers`);
      } finally {
        stub.cleanup();
      }
    } finally {
      delete process.env[name];
    }
  }
});

test("v2: a stale persisted display choice cannot hide a surface, but a persisted fold is honoured", { timeout: 30000 }, async () => {
  const stale = await startStub({
    messagesBySession: { ses_go: GO_MESSAGES() },
    storeSeed: { display: "none" },
  });
  try {
    assert.ok(stale.claimsFor(SIDEBAR).length >= 1, "the sidebar registers despite display=none in the store");
    assert.ok(stale.claimsFor(STATUSLINE).length >= 1, "the statusline registers despite display=none in the store");
  } finally {
    stale.cleanup();
  }

  const folded = await startStub({
    messagesBySession: { ses_go: GO_MESSAGES() },
    storeSeed: { collapsed_sidebar: true },
  });
  try {
    folded.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    folded.renderLatest(SIDEBAR, { sessionID: "ses_go" });
    await sleep(700);
    assert.equal(
      folded.renderLatest(SIDEBAR, { sessionID: "ses_go" }),
      null,
      "the collapsed_sidebar fold must be read out of the store object",
    );
    assert.ok(
      folded.renderLatest(STATUSLINE, { sessionID: "ses_go" })?.__element,
      "folding the sidebar leaves the statusline up",
    );
  } finally {
    folded.cleanup();
  }
});

test("v2: dispose clears pending repaint timers", { timeout: 30000 }, async () => {
  const messages = GO_MESSAGES();
  const stub = await startStub({ messagesBySession: { ses_go: messages } });
  stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
  stub.renderLatest(SIDEBAR, { sessionID: "ses_go" });
  await waitFor(() => stub.renderLatest(SIDEBAR, { sessionID: "ses_go" })?.__element === true);
  const claimsBefore = stub.claims.length;
  messages.push(v2Message("m_late", "late-model"));
  stub.fire();
  stub.cleanup();
  await sleep(900);
  assert.equal(stub.claims.length, claimsBefore, "no claim may register after dispose");
});
