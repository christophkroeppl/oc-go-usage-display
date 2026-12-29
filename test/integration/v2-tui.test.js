// Integration tier: the built opencode v2 TUI bundle
// (`dist/plugins/oc-go-usage-display.v2.tui.ts`) against a faithful stub host.
//
// The stub models the host the way the v2 SDK describes it: `ui.slot`
// registers a claim and the host calls its `render(input)` at registration
// and again whenever that slot's input changes; the claim the host displays
// is the latest non-disposed one, painted with whatever its last render
// returned. `storage.memory` is `[storeObject, setter]` (the store is an
// object, not a function) and `ctx.theme` is a mutable ResolvedTheme. The
// `@opentui/solid` jsx runtime is mocked to return element descriptors
// instead of touching a renderer, so a render's props (weights, theme,
// expanded, onToggle) are observable without a PTY. Requires a prior
// `bun run build`; run via `bun test` (the mock.module below is bun-only),
// like the rest of the integration tier through scripts/run-test-files.mjs.

import { mock } from "bun:test";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { RGBA } from "@opentui/core";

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
const makeRgbaTheme = (baseHex = "#ffffff") => ({
  text: { base: RGBA.fromHex(baseHex), muted: RGBA.fromHex("#888888"), feedback: { error: { base: RGBA.fromHex("#ff0000") } } },
  background: { base: RGBA.fromHex("#000000"), raised: { base: RGBA.fromHex("#111111") } },
});

const v2Message = (id, modelID, providerID = "opencode-go", tokens = { input: 100, output: 10 }) => ({
  id,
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

function makeStub({ messagesBySession = {}, storeSeed = {}, theme = makeTheme() } = {}) {
  const store = { ...storeSeed };
  const claims = [];
  const inputs = { [SIDEBAR]: {}, [STATUSLINE]: {} };
  const slotAttempts = { [SIDEBAR]: 0, [STATUSLINE]: 0 };
  const throwNextSlot = new Set();
  let listener = null;
  let currentTheme = theme;
  const sessions = {};

  const latestActive = (append) => [...claims].reverse().find((claim) => claim.append === append && !claim.disposed);
  const renderClaim = (claim, input) => {
    try {
      claim.displayed = claim.render(input);
    } catch (error) {
      claim.displayed = { __error: String(error?.message ?? error) };
    }
    return claim.displayed;
  };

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
        slotAttempts[claim.append] = (slotAttempts[claim.append] ?? 0) + 1;
        if (throwNextSlot.has(claim.append)) {
          throwNextSlot.delete(claim.append);
          throw new Error("slot registration refused");
        }
        const record = { append: claim.append, render: claim.render, disposed: false, displayed: undefined };
        claims.push(record);
        renderClaim(record, inputs[claim.append] ?? {});
        return () => {
          record.disposed = true;
        };
      },
    },
  };

  const claimsFor = (append) => claims.filter((claim) => claim.append === append);
  const displayed = (append) => latestActive(append)?.displayed ?? null;
  const setInput = (append, sessionID) => {
    inputs[append] = sessionID ? { sessionID, mode: "normal", showDetails: true } : {};
    const claim = latestActive(append);
    if (claim) renderClaim(claim, inputs[append]);
  };
  const setSession = (sessionID) => {
    setInput(SIDEBAR, sessionID);
    setInput(STATUSLINE, sessionID);
  };
  const fire = () => listener?.({});
  const failNextSlot = (append) => throwNextSlot.add(append);

  return { ctx, store, claims, claimsFor, displayed, setInput, setSession, fire, failNextSlot, slotAttempts, messagesBySession, sessions };
}

async function startStub(options) {
  const stub = makeStub(options);
  const cleanup = plugin.setup(stub.ctx);
  assert.equal(typeof cleanup, "function", "v2 setup must return a cleanup");
  const ready = await waitFor(() => stub.claimsFor(SIDEBAR).length > 0 || stub.claimsFor(STATUSLINE).length > 0);
  assert.ok(ready, "the first paint must register a claim");
  return { ...stub, cleanup };
}

const GO_MESSAGES = () => [v2Message("m1", "mimo-v2.6-pro")];

test("v2: no session in the slot input renders nothing, and opening a Go session brings the claim back at once", { timeout: 30000 }, async () => {
  const stub = await startStub({ messagesBySession: { ses_go: GO_MESSAGES() } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    assert.equal(stub.displayed(SIDEBAR), null, "sidebar renders nothing without a slot sessionID");
    assert.equal(stub.displayed(STATUSLINE), null, "statusline renders nothing at home");

    stub.setSession("ses_go");
    const element = stub.displayed(SIDEBAR);
    assert.ok(element?.__element, "the existing claim renders the new session immediately on the input change");
    assert.equal(element.props.weights.models.length, 1, "weights are computed from the v2 messages for that session");
    assert.equal(element.props.weights.models[0].modelID, "mimo-v2.6-pro");
    assert.ok(stub.displayed(STATUSLINE)?.__element, "the statusline renders for the session too");

    stub.setSession(null);
    assert.equal(stub.displayed(SIDEBAR), null, "leaving the session renders nothing again");
    assert.equal(stub.displayed(STATUSLINE), null, "the statusline leaves the home screen with the session");

    stub.setSession("ses_go");
    assert.ok(stub.displayed(SIDEBAR)?.__element, "returning to the same session renders again");
    assert.ok(stub.displayed(STATUSLINE)?.__element, "the statusline returns with the session");
  } finally {
    stub.cleanup();
  }
});

test("v2: different sessions per surface settle with a bounded claim count and each surface shows its own", { timeout: 30000 }, async () => {
  const stub = await startStub({
    messagesBySession: {
      ses_a: [v2Message("m1", "alpha-model")],
      ses_b: [v2Message("m2", "beta-model")],
    },
  });
  try {
    stub.sessions.ses_a = { model: { providerID: "opencode-go", id: "alpha-model" } };
    stub.sessions.ses_b = { model: { providerID: "opencode-go", id: "beta-model" } };
    stub.setInput(SIDEBAR, "ses_a");
    stub.setInput(STATUSLINE, "ses_b");

    assert.equal(stub.displayed(SIDEBAR)?.props?.weights?.models?.[0]?.modelID, "alpha-model", "the sidebar shows its own session");
    assert.ok(stub.displayed(STATUSLINE)?.__element, "the statusline shows its own session");

    stub.fire();
    await sleep(900);
    const settledSidebar = stub.claimsFor(SIDEBAR).length;
    const settledStatusline = stub.claimsFor(STATUSLINE).length;
    for (let index = 0; index < 6; index += 1) {
      stub.fire();
      await sleep(200);
    }
    assert.equal(stub.claimsFor(SIDEBAR).length, settledSidebar, "the sidebar must not keep remounting");
    assert.equal(stub.claimsFor(STATUSLINE).length, settledStatusline, "the statusline must not keep remounting");
    assert.equal(stub.displayed(SIDEBAR)?.props?.weights?.models?.[0]?.modelID, "alpha-model");
    assert.ok(stub.displayed(STATUSLINE)?.__element);
  } finally {
    stub.cleanup();
  }
});

test("v2: switching A to B paints the new session immediately, even while events stream", { timeout: 30000 }, async () => {
  const stub = await startStub({
    messagesBySession: {
      ses_a: [v2Message("m1", "alpha-model")],
      ses_b: [v2Message("m2", "beta-model")],
    },
  });
  const streaming = setInterval(() => stub.fire(), 50);
  try {
    stub.sessions.ses_a = { model: { providerID: "opencode-go", id: "alpha-model" } };
    stub.sessions.ses_b = { model: { providerID: "opencode-go", id: "beta-model" } };
    stub.setSession("ses_a");
    assert.equal(stub.displayed(SIDEBAR)?.props?.weights?.models?.[0]?.modelID, "alpha-model");
    const claimsBefore = stub.claims.length;

    const started = performance.now();
    stub.setSession("ses_b");
    const elapsed = performance.now() - started;
    assert.equal(
      stub.displayed(SIDEBAR)?.props?.weights?.models?.[0]?.modelID,
      "beta-model",
      "the sidebar shows B as soon as its input changes, not after a debounce",
    );
    assert.ok(stub.displayed(STATUSLINE)?.__element, "the statusline shows B immediately too");
    assert.ok(elapsed < 150, `the A->B paint took ${Math.round(elapsed)}ms`);
    assert.equal(stub.claims.length, claimsBefore, "serving the new session needs no remount");
  } finally {
    clearInterval(streaming);
    stub.cleanup();
  }
});

test("v2: a slot() failure resets the key and the next scheduled paint retries", { timeout: 30000 }, async () => {
  const messages = GO_MESSAGES();
  const stub = await startStub({ messagesBySession: { ses_go: messages } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    stub.setSession("ses_go");
    assert.ok(stub.displayed(SIDEBAR)?.__element);

    stub.failNextSlot(SIDEBAR);
    messages.push(v2Message("m2", "qwen3-max"));
    stub.fire();
    assert.ok(
      await waitFor(() => stub.slotAttempts[SIDEBAR] > 1 && stub.displayed(SIDEBAR) === null),
      "the failed registration leaves nothing displayed",
    );
    const attemptsAfterFailure = stub.slotAttempts[SIDEBAR];
    await sleep(900);
    assert.equal(stub.slotAttempts[SIDEBAR], attemptsAfterFailure, "a failure must not retry in a tight loop");

    stub.fire();
    assert.ok(
      await waitFor(() => stub.displayed(SIDEBAR)?.__element === true),
      "the next scheduled paint retries and succeeds",
    );
    assert.deepStrictEqual(
      stub.displayed(SIDEBAR).props.weights.models.map((model) => model.modelID),
      ["mimo-v2.6-pro", "qwen3-max"],
    );
  } finally {
    stub.cleanup();
  }
});

test("v2: a message change repaints while the models section is expanded", { timeout: 30000 }, async () => {
  const messages = GO_MESSAGES();
  const stub = await startStub({ messagesBySession: { ses_go: messages } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    stub.setSession("ses_go");
    const expandedElement = stub.displayed(SIDEBAR);
    assert.equal(expandedElement?.props?.expanded, false);
    expandedElement.props.onToggle();
    assert.equal(stub.displayed(SIDEBAR)?.props?.expanded, true, "the toggle expanded the section");

    const claimsBefore = stub.claimsFor(SIDEBAR).length;
    messages.push(v2Message("m2", "qwen3-max", "opencode-go", { input: 500, output: 10 }));
    stub.fire();
    assert.ok(
      await waitFor(() => stub.claimsFor(SIDEBAR).length > claimsBefore),
      "a new assistant message must repaint the expanded sidebar at once",
    );
    assert.equal(stub.displayed(SIDEBAR)?.props?.expanded, true, "the repaint keeps the section expanded");
    assert.deepStrictEqual(
      stub.displayed(SIDEBAR).props.weights.models.map((model) => model.modelID),
      ["qwen3-max", "mimo-v2.6-pro"],
      "the repainted claim carries the new weights",
    );
  } finally {
    stub.cleanup();
  }
});

test("v2: a message change repaints the collapsed sidebar without waiting for a tick", { timeout: 30000 }, async () => {
  const messages = GO_MESSAGES();
  const stub = await startStub({ messagesBySession: { ses_go: messages } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    stub.setSession("ses_go");
    assert.ok(stub.displayed(SIDEBAR)?.__element);
    const claimsBefore = stub.claimsFor(SIDEBAR).length;
    messages.push(v2Message("m2", "qwen3-max"));
    stub.fire();
    assert.ok(
      await waitFor(() => stub.claimsFor(SIDEBAR).length > claimsBefore),
      "the visible model output must change the repaint key when a message lands",
    );
  } finally {
    stub.cleanup();
  }
});

test("v2: nothing remounts when the visible output does not change, and a visible change still does", { timeout: 30000 }, async () => {
  const message = v2Message("m1", "mimo-v2.6-pro", "opencode-go", { input: 10000, output: 10 });
  const stub = await startStub({ messagesBySession: { ses_go: [message] } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    stub.setSession("ses_go");
    assert.ok(stub.displayed(SIDEBAR)?.__element);
    stub.displayed(SIDEBAR).props.onToggle();
    assert.equal(stub.displayed(SIDEBAR)?.props?.expanded, true, "expanded, so the footer lines are part of the visible output");
    await sleep(900);
    const claimsBefore = stub.claims.length;

    for (let index = 0; index < 3; index += 1) {
      stub.fire();
      await sleep(500);
    }
    assert.equal(stub.claims.length, claimsBefore, "repeated paints with identical output must not remount");

    message.tokens = { input: 10005, output: 10 };
    stub.fire();
    await sleep(900);
    assert.equal(stub.claims.length, claimsBefore, "exact token counts that format identically must not remount");

    message.tokens = { input: 50000, output: 10 };
    stub.fire();
    assert.ok(
      await waitFor(() => stub.claims.length > claimsBefore),
      "a token count that changes the formatted footer must repaint",
    );
  } finally {
    stub.cleanup();
  }
});

test("v2: a provider switch in the same session repaints the statusline", { timeout: 30000 }, async () => {
  const messages = GO_MESSAGES();
  const stub = await startStub({ messagesBySession: { ses_go: messages } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    stub.setSession("ses_go");
    assert.ok(stub.displayed(STATUSLINE)?.__element);
    const claimsBefore = stub.claimsFor(STATUSLINE).length;
    messages.splice(0, messages.length, v2Message("m9", "other-model", "some-other-provider"));
    stub.fire();
    assert.ok(
      await waitFor(() => stub.claimsFor(STATUSLINE).length > claimsBefore),
      "leaving the Go provider must change the statusline's visible output and repaint",
    );
    assert.equal(stub.displayed(STATUSLINE), null, "the statusline folds away once the session runs on a non-Go provider");
  } finally {
    stub.cleanup();
  }
});

test("v2: a changed theme colour forces a repaint; freshly allocated equal colours do not", { timeout: 30000 }, async () => {
  const stub = await startStub({ messagesBySession: { ses_go: GO_MESSAGES() } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    stub.setSession("ses_go");
    assert.ok(stub.displayed(SIDEBAR)?.__element);
    const claimsBefore = stub.claimsFor(SIDEBAR).length;

    stub.ctx.theme = makeTheme("#ffffff");
    stub.fire();
    await sleep(900);
    assert.equal(stub.claimsFor(SIDEBAR).length, claimsBefore, "equal colours in fresh objects must not repaint");

    stub.ctx.theme = makeTheme("#ff0000");
    stub.fire();
    assert.ok(
      await waitFor(() => stub.claimsFor(SIDEBAR).length > claimsBefore),
      "a changed used colour must repaint",
    );
    assert.equal(stub.displayed(SIDEBAR)?.props?.theme?.current?.text?.hex, "#ff0000", "the repaint paints with the new theme");
  } finally {
    stub.cleanup();
  }
});

test("v2: real RGBA colours compare by value, and unknown colour shapes fall back to reference equality", { timeout: 30000 }, async () => {
  const stub = await startStub({ messagesBySession: { ses_go: GO_MESSAGES() }, theme: makeRgbaTheme("#ffffff") });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    stub.setSession("ses_go");
    assert.ok(stub.displayed(SIDEBAR)?.__element);
    const claimsBefore = stub.claimsFor(SIDEBAR).length;

    stub.ctx.theme = makeRgbaTheme("#ffffff");
    stub.fire();
    await sleep(900);
    assert.equal(stub.claimsFor(SIDEBAR).length, claimsBefore, "freshly allocated equal RGBA colours must not repaint");

    stub.ctx.theme = makeRgbaTheme("#00ff00");
    stub.fire();
    assert.ok(
      await waitFor(() => stub.claimsFor(SIDEBAR).length > claimsBefore),
      "a different RGBA value must repaint",
    );
    assert.deepStrictEqual(
      stub.displayed(SIDEBAR).props.theme.current.text.toInts(),
      RGBA.fromHex("#00ff00").toInts(),
      "the repaint carries the new RGBA colour",
    );

    const unknown = { weird: 1 };
    stub.ctx.theme = {
      text: { base: unknown, muted: unknown, feedback: { error: { base: unknown } } },
      background: { base: unknown, raised: { base: unknown } },
    };
    stub.fire();
    assert.ok(
      await waitFor(() => stub.claimsFor(SIDEBAR).length > claimsBefore + 1),
      "switching to an unknown-shape colour repaints once",
    );
    const settled = stub.claimsFor(SIDEBAR).length;
    stub.fire();
    await sleep(900);
    stub.fire();
    await sleep(900);
    assert.equal(stub.claimsFor(SIDEBAR).length, settled, "the same unknown colour references must not repaint on every tick");
  } finally {
    stub.cleanup();
  }
});

test("v2: sparse events debounce, continuous events still repaint within the maximum wait", { timeout: 30000 }, async () => {
  const messages = GO_MESSAGES();
  const stub = await startStub({ messagesBySession: { ses_go: messages } });
  try {
    stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
    stub.setSession("ses_go");
    assert.ok(stub.displayed(SIDEBAR)?.__element);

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
    const started = performance.now();
    let repaintedAt = null;
    while (performance.now() - started < 4000) {
      stub.fire();
      if (stub.claimsFor(SIDEBAR).length > burstBefore) {
        repaintedAt = performance.now() - started;
        break;
      }
      await sleep(100);
    }
    assert.ok(repaintedAt !== null, "continuous events must not starve the repaint");
    assert.ok(repaintedAt <= 2600, `the maximum wait must cap the debounce (repainted after ${Math.round(repaintedAt)}ms)`);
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
    folded.setSession("ses_go");
    assert.equal(folded.displayed(SIDEBAR), null, "the collapsed_sidebar fold must be read out of the store object");
    assert.ok(folded.displayed(STATUSLINE)?.__element, "folding the sidebar leaves the statusline up");
  } finally {
    folded.cleanup();
  }
});

test("v2: dispose clears pending repaint timers", { timeout: 30000 }, async () => {
  const messages = GO_MESSAGES();
  const stub = await startStub({ messagesBySession: { ses_go: messages } });
  stub.sessions.ses_go = { model: { providerID: "opencode-go", id: "mimo" } };
  stub.setSession("ses_go");
  assert.ok(stub.displayed(SIDEBAR)?.__element);
  const claimsBefore = stub.claims.length;
  messages.push(v2Message("m_late", "late-model"));
  stub.fire();
  stub.cleanup();
  await sleep(900);
  assert.equal(stub.claims.length, claimsBefore, "no claim may register after dispose");
});
