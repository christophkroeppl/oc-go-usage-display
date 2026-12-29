// Integration tier: rendered reactivity of the shared TUI layer and the two
// host entries, driven through a real @opentui/solid renderer (`testRender`)
// rather than a pane.
//
// The bundles under test are built HERE with esbuild's automatic JSX -- the
// same settings as `scripts/build-plugins.mjs` -- not with Solid's compiler
// and not from the `tsc` output. That is the whole point: under automatic JSX
// a `<Show when={...}>` is a plain value evaluated once at mount and a plain
// child is never re-invoked, which is exactly the class of bug these tests pin
// (a statusline latched on its first snapshot, a slot rebuilt by an unrelated
// session-list change, theme colours read once). Solid's compiler would hide
// every one of them by wrapping the expressions in computations of its own.
//
// The esbuild alias below also pins `solid-js` to its browser build and
// `@opentui/solid` to its node entry: a bare `solid-js` import under
// bun/node conditions resolves to the SERVER build, whose effects never
// re-run, which would silently neutralise every reactive assertion here.
// Everything the test drives (signals, renderer, jsx) arrives through the one
// bundled harness module so there is exactly one solid copy in play.
//
// Everything runs against stub hosts in a redirected HOME/XDG root -- never
// the real `~/.config/{opencode,kilo}` or any credential store.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "oc-go-usage-display-tui-reactive-"));

process.env.HOME = path.join(TMP_ROOT, "home");
process.env.XDG_CONFIG_HOME = path.join(TMP_ROOT, "xdg-config");
process.env.XDG_DATA_HOME = path.join(TMP_ROOT, "xdg-data");
process.env.OPENCODE_CONFIG_DIR = path.join(TMP_ROOT, "opencode-config");
process.env.KILO_CONFIG_DIR = path.join(TMP_ROOT, "kilo-config");
process.env.OPENCODE_OC_GO_MOCK = "1";
process.env.KILO_OC_GO_MOCK = "1";
for (const prefix of ["OPENCODE_OC_GO_", "KILO_OC_GO_"]) {
  for (const suffix of ["API_KEY", "AUTH_COOKIE", "WORKSPACE_ID", "DISPLAY", "SIDEBAR", "STATUSLINE", "SIDEBAR_MODE"]) {
    delete process.env[`${prefix}${suffix}`];
  }
}
for (const dir of ["home", "xdg-config", "xdg-data", "opencode-config", "kilo-config"]) {
  fs.mkdirSync(path.join(TMP_ROOT, dir), { recursive: true });
}
fs.symlinkSync(path.join(REPO_DIR, "node_modules"), path.join(TMP_ROOT, "node_modules"), "dir");
after(() => fs.rmSync(TMP_ROOT, { recursive: true, force: true }));

// @opentui/core ships separate glibc and musl renderers and defaults to glibc.
// The test container is Alpine, so pick musl there before anything loads it.
if (fs.existsSync("/etc/alpine-release")) process.env.OPENTUI_LIBC ??= "musl";
const esbuild = await import("esbuild");

// Bundle one source entry exactly as `scripts/build-plugins.mjs` bundles for
// deployment (automatic JSX, host packages external), wrapped in a driver
// that also re-exports the renderer/signal harness from the SAME bundle.
async function bundleEntry(entry, outName, { withDefault = false } = {}) {
  const entryAbs = path.join(REPO_DIR, entry);
  const driver = path.join(TMP_ROOT, `${outName}.driver.mjs`);
  const outfile = path.join(TMP_ROOT, outName);
  fs.writeFileSync(
    driver,
    [
      `export * from ${JSON.stringify(entryAbs)};`,
      withDefault ? `export { default } from ${JSON.stringify(entryAbs)};` : "",
      `export { testRender } from "@opentui/solid";`,
      `export { jsx } from "@opentui/solid/jsx-runtime";`,
      `export { createSignal, createMemo, createEffect } from "solid-js";`,
      `export { reactiveChild } from ${JSON.stringify(path.join(REPO_DIR, "src/tui-shared.tsx"))};`,
      `export { RGBA } from "@opentui/core";`,
      "",
    ].join("\n"),
  );
  await esbuild.build({
    bundle: true,
    platform: "node",
    format: "esm",
    target: "es2022",
    legalComments: "none",
    entryPoints: [driver],
    outfile,
    jsx: "automatic",
    jsxImportSource: "@opentui/solid",
    alias: {
      "solid-js": path.join(REPO_DIR, "node_modules/solid-js/dist/solid.js"),
      "solid-js/dist/solid.js": path.join(REPO_DIR, "node_modules/solid-js/dist/solid.js"),
      "@opentui/solid": path.join(REPO_DIR, "node_modules/@opentui/solid/index.js"),
      "@opentui/solid/jsx-runtime": path.join(REPO_DIR, "node_modules/@opentui/solid/jsx-runtime.js"),
    },
    external: ["@opencode-ai/plugin", "@opencode-ai/plugin/*", "@kilocode/plugin", "@kilocode/plugin/*", "@opentui/core", "@opentui/core/*"],
  });
  return import(pathToFileURL(outfile).href);
}

const shared = await bundleEntry("src/tui-shared.tsx", "tui-shared.bundle.mjs");
const { GoStatusline, testRender, jsx, createSignal } = shared;
const kiloEntry = await bundleEntry("src/tui.kilo.tsx", "tui.kilo.bundle.mjs", { withDefault: true });
const opencodeEntry = await bundleEntry("src/tui.tsx", "tui.bundle.mjs", { withDefault: true });

function frameHas(setup, needle) {
  return setup.captureCharFrame().includes(needle);
}

async function renderNode(node, { width = 64, height = 12 } = {}) {
  const setup = await testRender(node, { width, height });
  setup.renderer.start();
  await setup.renderOnce();
  return setup;
}

function planWindow(percent) {
  return { percent, limited: false, resetInSec: 3600, resetText: null };
}

test("GoStatusline appears when a snapshot arrives after mount, updates, and clears when empty", async () => {
  const [snapshot, setSnapshot] = createSignal(null);
  const setup = await renderNode(() => jsx("box", { children: GoStatusline({ snapshot }) }));
  try {
    await setup.waitForVisualIdle();
    assert.equal(frameHas(setup, "Go 5h"), false, "no snapshot at mount: no line");

    setSnapshot({ source: "live", rolling: planWindow(42), weekly: planWindow(15), monthly: planWindow(61) });
    await setup.waitForFrame((frame) => frame.includes("Go 5h 42%"));
    assert.ok(frameHas(setup, "Go 5h 42% | 7d 15% | 30d 61%"), "the arriving snapshot renders");

    setSnapshot({ source: "live", rolling: planWindow(43), weekly: planWindow(15), monthly: planWindow(61) });
    await setup.waitForFrame((frame) => frame.includes("Go 5h 43%"));
    assert.ok(frameHas(setup, "Go 5h 43%"), "a later snapshot replaces the line, not the latched first one");

    setSnapshot({ source: "live", rolling: null, weekly: null, monthly: null });
    await setup.waitForFrame((frame) => !frame.includes("Go 5h"));
    assert.equal(frameHas(setup, "Go 5h"), false, "an empty snapshot clears the line");

    setSnapshot(null);
    await setup.waitForVisualIdle();
    assert.equal(frameHas(setup, "Go 5h"), false, "and a null snapshot keeps it clear");
  } finally {
    setup.renderer.destroy();
  }
});

// --- B2+B3: host-panel ownership (`syncHostPanelOwnership`) ---
//
// The Kilo band retires the host's token-usage panel through a persisted
// deactivate. Without a record of WHO switched it off, that deactivate
// outlives the plugin: disabling/uninstalling us, or running with
// `KILO_OC_GO_SIDEBAR=0`, used to leave Kilo's panel off for good -- and
// while we WERE running, the band switched the panel back on whenever we
// stopped owning it, overriding a user who had disabled it themselves.
// The wrapper's KV claim (`host_usage_panel_retired`) separates the two.

const PANEL_ID = "internal:kilo-sidebar-usage";
const RETIRED_KEY = "host_usage_panel_retired";
const { syncHostPanelOwnership } = shared;

function makePanelStub({ enabled = true, flag = undefined, listThrows = false } = {}) {
  const kv = new Map();
  if (flag !== undefined) kv.set(RETIRED_KEY, flag);
  const events = [];
  const state = { enabled };
  const api = {
    kv: {
      get(key, fallback) {
        return kv.has(key) ? kv.get(key) : fallback;
      },
      set(key, value) {
        events.push(`kv:${key}=${String(value)}`);
        kv.set(key, value);
      },
    },
    client: { app: { async log() {} } },
    plugins: {
      list() {
        if (listThrows) throw new Error("no plugin registry");
        return [{ id: PANEL_ID, enabled: state.enabled, active: state.enabled }];
      },
      async activate(id) {
        events.push("activate");
        assert.equal(id, PANEL_ID);
        state.enabled = true;
        return true;
      },
      async deactivate(id) {
        events.push("deactivate");
        assert.equal(id, PANEL_ID);
        state.enabled = false;
        return true;
      },
    },
  };
  return { api, kv, events, state };
}

test("ownership: wanting off claims the panel BEFORE we switch it, and only then", async () => {
  const stub = makePanelStub({ enabled: true });
  const nowEnabled = await syncHostPanelOwnership(stub.api, PANEL_ID, false);
  assert.equal(nowEnabled, false, "the panel is off afterwards");
  assert.equal(stub.state.enabled, false);
  assert.equal(stub.kv.get(RETIRED_KEY), true, "we recorded the retirement as ours");
  assert.deepStrictEqual(
    stub.events,
    [`kv:${RETIRED_KEY}=true`, "deactivate"],
    "the claim lands first, so a crash between claim and switch is retried by the next sync",
  );

  stub.events.length = 0;
  await syncHostPanelOwnership(stub.api, PANEL_ID, false);
  assert.deepStrictEqual(stub.events, [], "already off and claimed: nothing left to do");
});

test("ownership: wanting on restores only a panel we retired, then clears the claim", async () => {
  const stub = makePanelStub({ enabled: false, flag: true });
  const nowEnabled = await syncHostPanelOwnership(stub.api, PANEL_ID, true);
  assert.equal(nowEnabled, true);
  assert.equal(stub.state.enabled, true, "our retirement is undone");
  assert.equal(stub.kv.get(RETIRED_KEY), false, "and the claim is cleared");
  assert.deepStrictEqual(
    stub.events,
    ["activate", `kv:${RETIRED_KEY}=false`],
    "the clear lands after the switch, so a crash in between is cleared by the next sync",
  );
});

test("ownership: a panel the user turned off themselves is never switched back on", async () => {
  const stub = makePanelStub({ enabled: false, flag: false });
  const nowEnabled = await syncHostPanelOwnership(stub.api, PANEL_ID, true);
  assert.equal(nowEnabled, false);
  assert.equal(stub.state.enabled, false, "flag=false means the user chose this; respect it");
  assert.equal(stub.kv.has(RETIRED_KEY) === false, false);
  assert.equal(stub.kv.get(RETIRED_KEY), false, "the user's choice stays recorded as theirs");
  assert.deepStrictEqual(stub.events, [], "no switch, no claim write");

  // And if we later retire a panel the user had turned back on, that
  // transition is ours to claim from that moment.
  stub.state.enabled = true;
  await syncHostPanelOwnership(stub.api, PANEL_ID, false);
  assert.equal(stub.kv.get(RETIRED_KEY), true);
  assert.deepStrictEqual(stub.events, [`kv:${RETIRED_KEY}=true`, "deactivate"]);
});

test("ownership migration (integrated): no flag + panel off is an older version's retirement, treat as ours", async () => {
  const stub = makePanelStub({ enabled: false, flag: undefined });
  const nowEnabled = await syncHostPanelOwnership(stub.api, PANEL_ID, true, { absentFlagIsOurs: true });
  assert.equal(nowEnabled, true, "integrated migration reading: restore, do not strand the user");
  assert.equal(stub.state.enabled, true);
  assert.equal(stub.kv.get(RETIRED_KEY), false);
});

test("ownership migration (standalone): no flag + panel off is the user's choice, recorded false and left off", async () => {
  const stub = makePanelStub({ enabled: false, flag: undefined });
  const nowEnabled = await syncHostPanelOwnership(stub.api, PANEL_ID, true, { absentFlagIsOurs: false });
  assert.equal(nowEnabled, false, "standalone migration reading: older versions re-enabled the panel there, so off+absent was never ours");
  assert.equal(stub.state.enabled, false, "the panel stays off");
  assert.equal(stub.kv.get(RETIRED_KEY), false, "and the choice is recorded as the user's");

  const stubOff = makePanelStub({ enabled: false, flag: undefined });
  await syncHostPanelOwnership(stubOff.api, PANEL_ID, false, { absentFlagIsOurs: false });
  assert.equal(stubOff.kv.get(RETIRED_KEY), false, "wanting off in standalone records false too, never an adoption");
  assert.deepStrictEqual(stubOff.events, [`kv:${RETIRED_KEY}=false`]);
});

test("ownership migration: no flag + panel on writes false and switches nothing", async () => {
  const stub = makePanelStub({ enabled: true, flag: undefined });
  const nowEnabled = await syncHostPanelOwnership(stub.api, PANEL_ID, true);
  assert.equal(nowEnabled, true);
  assert.deepStrictEqual(stub.events, [`kv:${RETIRED_KEY}=false`], "panel already on: just record that nobody retired it");
});

test("ownership migration (integrated): no flag + panel off + wanting off adopts the claim without switching", async () => {
  const stub = makePanelStub({ enabled: false, flag: undefined });
  await syncHostPanelOwnership(stub.api, PANEL_ID, false, { absentFlagIsOurs: true });
  assert.equal(stub.kv.get(RETIRED_KEY), true, "adopted, so a later want-on restores it");
  assert.deepStrictEqual(stub.events, [`kv:${RETIRED_KEY}=true`]);
});

test("ownership: an unreadable panel state switches nothing and writes no flag", async () => {
  const stub = makePanelStub({ enabled: false, flag: undefined, listThrows: true });
  assert.equal(await syncHostPanelOwnership(stub.api, PANEL_ID, true), false);
  assert.equal(await syncHostPanelOwnership(stub.api, PANEL_ID, false), false);
  assert.deepStrictEqual(stub.events, [], "unknown is not off: claiming or restoring on a guess is how panels vanish");
  assert.equal(stub.kv.has(RETIRED_KEY), false);
});

test("ownership: a failed deactivate keeps the claim, so the next sync retries the switch", async () => {
  const stub = makePanelStub({ enabled: true });
  stub.api.plugins.deactivate = async () => {
    stub.events.push("deactivate");
    throw new Error("deactivate refused");
  };
  assert.equal(await syncHostPanelOwnership(stub.api, PANEL_ID, false), true, "panel is still on");
  assert.equal(stub.kv.get(RETIRED_KEY), true, "but the claim stands: this switch is ours to finish");

  stub.api.plugins.deactivate = async () => {
    stub.events.push("deactivate");
    stub.state.enabled = false;
    return true;
  };
  await syncHostPanelOwnership(stub.api, PANEL_ID, false);
  assert.equal(stub.state.enabled, false);
});

// --- B2 at the entry boundary: init with the sidebar off, and onDispose ---

const STUB_USAGE = {
  sessionIDs: ["ses_stub"],
  totals: { steps: 2, cost: 0.5, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 10, write: 2 } } },
  models: [
    {
      providerID: "opencode-go",
      modelID: "mimo-v2.6-pro",
      steps: 2,
      cost: 0.5,
      tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 10, write: 2 } },
    },
  ],
};

function makeKiloStubApi({ panelEnabled = true, flag = undefined } = {}) {
  const kv = new Map();
  if (flag !== undefined) kv.set(RETIRED_KEY, flag);
  const state = { panelEnabled };
  const slotRegistrations = [];
  const disposers = [];
  const logs = [];
  const eventHandlers = [];
  // Mutable host behaviour the panel tests flip between refetches:
  // `usage: "ok" | "fail" | (sessionID) => Promise<result>`,
  // `visibility: {status} | "throws" | "missing"`.
  const control = { usage: "ok", visibility: { status: "visible" }, usageBySession: null, visibilityBySession: null };
  const keymapLayers = [];
  const api = {
    kv: {
      get(key, fallback) {
        return kv.has(key) ? kv.get(key) : fallback;
      },
      set(key, value) {
        kv.set(key, value);
      },
    },
    slots: {
      register(registration) {
        slotRegistrations.push(registration);
        return `slot-${slotRegistrations.length}`;
      },
    },
    keymap: {
      registerLayer(layer) {
        keymapLayers.push(layer);
        return () => {};
      },
    },
    command: {
      register() {
        return () => {};
      },
    },
    event: {
      on(type, handler) {
        eventHandlers.push({ type, handler });
        return () => {};
      },
    },
    lifecycle: {
      onDispose(fn) {
        disposers.push(fn);
        return () => {};
      },
    },
    plugins: {
      list() {
        return [{ id: PANEL_ID, enabled: state.panelEnabled, active: state.panelEnabled }];
      },
      async activate() {
        state.panelEnabled = true;
        return true;
      },
      async deactivate() {
        state.panelEnabled = false;
        return true;
      },
    },
    route: { current: { name: "session" } },
    client: {
      app: {
        async log(entry) {
          logs.push(entry);
        },
      },
      kilocode: {
        async sessionModelUsage(parameters) {
          if (control.usageBySession !== null) {
            const produce = control.usageBySession[parameters.sessionID];
            if (produce !== undefined) return produce(parameters.sessionID);
          }
          if (control.usage === "fail") throw new Error("model-usage unavailable");
          return { data: STUB_USAGE, error: undefined };
        },
      },
      session: {
        async visibility(parameters) {
          if (control.visibilityBySession !== null) {
            const produce = control.visibilityBySession[parameters.sessionID];
            if (produce !== undefined) return produce(parameters.sessionID);
          }
          if (control.visibility === "throws") throw new Error("visibility unavailable");
          if (control.visibility === "missing") return undefined;
          if (control.visibility === "error-result") return { data: undefined, error: { message: "boom" } };
          return { data: control.visibility, error: undefined };
        },
      },
    },
    state: {
      config: { model: "opencode-go/mimo-v2.6-pro" },
      provider: [],
      session: {
        get: () => undefined,
        messages: () => [],
      },
    },
  };
  const allCommands = () => keymapLayers.flatMap((layer) => layer.commands ?? []);
  return { api, kv, state, slotRegistrations, disposers, logs, eventHandlers, control, keymapLayers, allCommands };
}

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

test("kilo init with the sidebar surface off restores a panel we retired", async () => {
  const stub = makeKiloStubApi({ panelEnabled: false, flag: true });
  try {
    await kiloEntry.default.tui(stub.api, { sidebar: false, statusline: true, sidebar_mode: "integrated" });
    await settle();
    assert.equal(stub.state.panelEnabled, true, "no band of ours will ever run, so init must hand the panel back");
    assert.equal(stub.kv.get(RETIRED_KEY), false, "and clear the claim");
    assert.equal(
      stub.slotRegistrations.some((r) => "sidebar_content" in r.slots),
      false,
      "the sidebar surface really is off",
    );
  } finally {
    for (const dispose of stub.disposers) await dispose();
  }
});

test("kilo init with the sidebar surface off leaves a user-disabled panel off", async () => {
  const stub = makeKiloStubApi({ panelEnabled: false, flag: false });
  try {
    await kiloEntry.default.tui(stub.api, { sidebar: false, statusline: true, sidebar_mode: "integrated" });
    await settle();
    assert.equal(stub.state.panelEnabled, false, "flag=false is the user's own choice, not ours to undo");
  } finally {
    for (const dispose of stub.disposers) await dispose();
  }
});

test("kilo onDispose restores a panel we retired, and only ours", async () => {
  const ours = makeKiloStubApi({ panelEnabled: false, flag: true });
  try {
    await kiloEntry.default.tui(ours.api, { sidebar: true, statusline: true, sidebar_mode: "integrated" });
    assert.equal(ours.disposers.length, 1);
    await ours.disposers[0]();
    assert.equal(ours.state.panelEnabled, true, "dispose is the last chance to hand the band back");
    assert.equal(ours.kv.get(RETIRED_KEY), false);
  } finally {
    for (const dispose of ours.disposers) await dispose();
  }

  const theirs = makeKiloStubApi({ panelEnabled: false, flag: false });
  try {
    await kiloEntry.default.tui(theirs.api, { sidebar: true, statusline: true, sidebar_mode: "integrated" });
    await theirs.disposers[0]();
    assert.equal(theirs.state.panelEnabled, false, "a user-disabled panel stays disabled through our dispose");
    assert.equal(theirs.kv.get(RETIRED_KEY), false);
  } finally {
    for (const dispose of theirs.disposers) await dispose();
  }
});

// --- B4 + B6: the integrated panel's data lifecycle ---
//
// Mounted through the real Kilo entry's sidebar slot. The panel refetches on
// `message.part.updated` step-finish events in the session tree; the tests
// fire that same handler the host would.

function makeFakeTheme(RGBA) {
  const c = (hex) => RGBA.fromHex(hex);
  return {
    current: {
      primary: c("#0000ff"),
      secondary: c("#00ffff"),
      accent: c("#ff00ff"),
      error: c("#ff0000"),
      warning: c("#ffa500"),
      success: c("#00ff00"),
      info: c("#0000ff"),
      text: c("#ffffff"),
      textMuted: c("#808080"),
      background: c("#000000"),
      backgroundElement: c("#111111"),
      border: c("#333333"),
      borderActive: c("#444444"),
      borderSubtle: c("#222222"),
      selectedListItemText: c("#ffffff"),
      listHighlighterBackground: c("#222222"),
      scrollbarThumb: c("#333333"),
      scrollbarTrack: c("#111111"),
      markdownLink: c("#0066ff"),
      markdownLinkText: c("#0066ff"),
      markdownCode: c("#ffa500"),
      markdownBlockQuote: c("#808080"),
      markdownEmph: c("#ffffff"),
      markdownStrong: c("#ffffff"),
      markdownH1: c("#ff0000"),
      markdownH2: c("#ffa500"),
      markdownH3: c("#ffff00"),
      markdownH4: c("#00ff00"),
      markdownH5: c("#00ffff"),
      markdownH6: c("#ff00ff"),
      markdownWorking: c("#808080"),
      markdownError: c("#ff0000"),
      diffAdded: c("#00ff00"),
      diffRemoved: c("#ff0000"),
      diffContext: c("#808080"),
      diffHunkHeader: c("#808080"),
      diffHighlightAdded: c("#00ff00"),
      diffHighlightRemoved: c("#ff0000"),
      editorCursor: c("#ffffff"),
      editorLineNumber: c("#808080"),
      editorActiveLineNumber: c("#ffffff"),
      editorSelectedLine: c("#222222"),
      editorSelectedText: c("#000000"),
      editorInactiveLineNumber: c("#444444"),
      syntaxComment: c("#808080"),
      syntaxKeyword: c("#ff00ff"),
      syntaxFunction: c("#0066ff"),
      syntaxVariable: c("#ffffff"),
      syntaxString: c("#00ff00"),
      syntaxNumber: c("#ffa500"),
      syntaxType: c("#00ffff"),
      syntaxOperator: c("#ffffff"),
      syntaxPunctuation: c("#808080"),
      thinkingOpacity: c("#808080"),
    },
  };
}

// Mounted through the kilo bundle's own testRender: each esbuild bundle
// carries its own solid copy, and a renderer from another bundle would drive
// a different signal system than the panel's.
async function mountIntegratedPanelKilo(stub, sessionId = "ses_stub") {
  await kiloEntry.default.tui(stub.api, { sidebar: true, statusline: true, sidebar_mode: "integrated" });
  const registration = stub.slotRegistrations.find((r) => "sidebar_content" in r.slots);
  assert.ok(registration, "the sidebar band must be registered");
  const slot = registration.slots.sidebar_content;
  const theme = makeFakeTheme(kiloEntry.RGBA);
  const setup = await kiloEntry.testRender(
    () =>
      kiloEntry.jsx("box", {
        flexDirection: "column",
        children: slot({ theme }, { session_id: sessionId }),
      }),
    { width: 72, height: 30 },
  );
  setup.renderer.start();
  await setup.renderOnce();
  return { setup, slot, theme };
}

function fireStepFinish(stub, sessionID = "ses_stub") {
  const handler = stub.eventHandlers.find((h) => h.type === "message.part.updated")?.handler;
  assert.ok(handler, "the panel must subscribe to step-finish events");
  handler({ properties: { part: { type: "step-finish" }, sessionID } });
}

test("B4: a failed refetch keeps the last good usage for the same session", async () => {
  const stub = makeKiloStubApi();
  const { setup } = await mountIntegratedPanelKilo(stub);
  try {
    await setup.waitForFrame((f) => f.includes("$0.50") && f.includes("mimo-v2.6-pro"));
    stub.control.usage = "fail";
    fireStepFinish(stub);
    // Give the failed refetch every chance to land...
    await new Promise((r) => setTimeout(r, 150));
    await setup.waitForVisualIdle();
    const frame = setup.captureCharFrame();
    assert.ok(frame.includes("$0.50"), "the good totals survive a failed refetch");
    assert.ok(frame.includes("mimo-v2.6-pro"), "and so do the model rows");
    assert.equal(frame.includes("Usage unavailable"), false, "stale-good is not the failed state");
  } finally {
    setup.renderer.destroy();
    for (const d of stub.disposers) await d();
  }
});

test("B4: a first-load failure shows unavailable, and the Go plan survives beside it", async () => {
  const stub = makeKiloStubApi();
  stub.control.usage = "fail";
  const { setup } = await mountIntegratedPanelKilo(stub);
  try {
    await setup.waitForFrame((f) => f.includes("Usage unavailable"));
    const frame = setup.captureCharFrame();
    assert.ok(frame.includes("Go Plan"), "the plan comes from a different endpoint and stays on screen");
  } finally {
    setup.renderer.destroy();
    for (const d of stub.disposers) await d();
  }
});

test("B4: a session change clears the old usage and late results from the old session are dropped", async () => {
  const stub = makeKiloStubApi();
  let resolveSesOne;
  const sesOnePromise = new Promise((resolve) => {
    resolveSesOne = resolve;
  });
  const usageTwo = {
    ...STUB_USAGE,
    totals: { ...STUB_USAGE.totals, cost: 9.99 },
    models: STUB_USAGE.models.map((m) => ({ ...m, cost: 9.99 })),
  };
  stub.control.usageBySession = {
    ses_one: () => sesOnePromise,
    ses_two: async () => ({ data: usageTwo, error: undefined }),
  };
  await kiloEntry.default.tui(stub.api, { sidebar: true, statusline: true, sidebar_mode: "integrated" });
  const registration = stub.slotRegistrations.find((r) => "sidebar_content" in r.slots);
  const slot = registration.slots.sidebar_content;
  const theme = makeFakeTheme(kiloEntry.RGBA);
  const [sessionId, setSessionId] = kiloEntry.createSignal("ses_one");
  const setup = await kiloEntry.testRender(
    () =>
      kiloEntry.jsx("box", {
        flexDirection: "column",
        children: kiloEntry.reactiveChild(() => slot({ theme }, { session_id: sessionId() })),
      }),
    { width: 72, height: 30 },
  );
  setup.renderer.start();
  await setup.renderOnce();
  try {
    await setup.waitForVisualIdle();
    setSessionId("ses_two");
    await setup.waitForFrame((f) => f.includes("$9.99"));
    resolveSesOne({ data: STUB_USAGE, error: undefined });
    await new Promise((r) => setTimeout(r, 150));
    await setup.waitForVisualIdle();
    const frame = setup.captureCharFrame();
    assert.ok(frame.includes("$9.99"), "the current session's numbers stand");
    assert.equal(frame.includes("$0.50"), false, "the late ses_one result was dropped, not applied");
  } finally {
    setup.renderer.destroy();
    for (const d of stub.disposers) await d();
  }
});

test("B6: cost shows when visibility is visible, hides header, row and cells when restricted or unavailable", async () => {
  for (const [status, expectCost] of [
    ["visible", true],
    ["restricted", false],
    ["unavailable", false],
  ]) {
    const stub = makeKiloStubApi();
    stub.control.visibility = { status };
    const { setup } = await mountIntegratedPanelKilo(stub);
    try {
      await setup.waitForFrame((f) => f.includes("mimo-v2.6-pro") && f.includes("Input"));
      await setup.waitForVisualIdle();
      const frame = setup.captureCharFrame();
      assert.ok(frame.includes("mimo-v2.6-pro"), `${status}: model rows still render`);
      assert.ok(frame.includes("Input"), `${status}: token totals still render`);
      if (expectCost) {
        assert.ok(frame.includes("$0.50"), `${status}: cost amount is shown`);
        assert.ok(frame.includes("Cost"), `${status}: Cost header/row is shown`);
      } else {
        assert.equal(frame.includes("$0.50"), false, `${status}: no cost amount anywhere`);
        assert.equal(frame.includes("Cost"), false, `${status}: no Cost row or header`);
      }
    } finally {
      setup.renderer.destroy();
      for (const d of stub.disposers) await d();
    }
  }
});

test("B6: a truly absent visibility endpoint shows cost; a failing probe hides it (Kilo shows cost only on visible)", async () => {
  // Truly absent: no session.visibility method on this host at all.
  {
    const stub = makeKiloStubApi();
    stub.api.client.session = undefined;
    const { setup } = await mountIntegratedPanelKilo(stub);
    try {
      await setup.waitForFrame((f) => f.includes("$0.50"));
      assert.ok(frameHas(setup, "mimo-v2.6-pro"), "absent endpoint: usage intact and cost shown without a probe");
    } finally {
      setup.renderer.destroy();
      for (const d of stub.disposers) await d();
    }
  }
  // Endpoint exists but fails/misanswers: unknown means hidden, usage untouched.
  for (const variant of ["throws", "error-result"]) {
    const stub = makeKiloStubApi();
    stub.control.visibility = variant;
    const { setup } = await mountIntegratedPanelKilo(stub);
    try {
      await setup.waitForFrame((f) => f.includes("mimo-v2.6-pro") && f.includes("Input"));
      await setup.waitForVisualIdle();
      const frame = setup.captureCharFrame();
      assert.equal(frame.includes("$0.50"), false, `${variant}: cost hidden on a failed first probe`);
      assert.equal(frame.includes("Cost"), false, `${variant}: no Cost row or header either`);
      assert.ok(frame.includes("Input"), `${variant}: usage itself is never wiped by the probe`);
    } finally {
      setup.renderer.destroy();
      for (const d of stub.disposers) await d();
    }
  }
});

test("B5: a live theme change repaints leaves, preserves fold state, and keeps header clicks working", async () => {
  const { CollapsibleSection, LabeledValueRow, MeterBar, GoPlanRow, GoShareRow, RGBA: SharedRGBA } = shared;
  const palettes = [
    { text: "#ffffff", muted: "#808080", bgElem: "#111111", error: "#ff0000", warning: "#ffa500" },
    { text: "#00ff00", muted: "#0000ff", bgElem: "#222222", error: "#ffffff", warning: "#123456" },
  ];
  const [paletteIdx, setPaletteIdx] = createSignal(0);
  const theme = {
    get current() {
      const p = palettes[paletteIdx()];
      return {
        text: SharedRGBA.fromHex(p.text),
        textMuted: SharedRGBA.fromHex(p.muted),
        backgroundElement: SharedRGBA.fromHex(p.bgElem),
        error: SharedRGBA.fromHex(p.error),
        warning: SharedRGBA.fromHex(p.warning),
      };
    },
  };
  const [expanded, setExpanded] = createSignal(true);
  const setup = await renderNode(
    () =>
      jsx("box", {
        flexDirection: "column",
        children: [
          CollapsibleSection({
            theme,
            label: "Models",
            count: () => 2,
            expanded,
            onToggle: () => setExpanded((v) => !v),
            body: () =>
              jsx("box", {
                flexDirection: "column",
                children: LabeledValueRow({ theme, row: { label: "Input", value: "100" } }),
              }),
          }),
          MeterBar({ theme, percent: 50, severity: "muted" }),
          GoPlanRow({ theme, row: { label: "5h", percent: 42, severity: "muted", reset: null } }),
          GoShareRow({ theme, percent: 25 }),
        ],
      }),
    { width: 64, height: 16 },
  );
  const fgOf = (needle) => {
    for (const line of setup.captureSpans().lines) {
      for (const span of line.spans) {
        if (span.text.includes(needle)) return span.fg.toInts().join(",");
      }
    }
    return null;
  };
  const bgPresent = (hex) => {
    const want = SharedRGBA.fromHex(hex).toInts().join(",");
    return setup.captureSpans().lines.some((line) => line.spans.some((s) => s.bg.toInts().join(",") === want && s.width > 0));
  };
  try {
    await setup.waitForFrame((f) => f.includes("Input") && f.includes("Go share"));
    await setup.waitFor(async () => fgOf("Models") === SharedRGBA.fromHex(palettes[0].text).toInts().join(","));
    assert.equal(fgOf("Input"), SharedRGBA.fromHex(palettes[0].muted).toInts().join(","), "palette A muted on the row label");
    assert.equal(fgOf("5h"), SharedRGBA.fromHex(palettes[0].muted).toInts().join(","), "palette A muted on the plan label");
    assert.ok(bgPresent(palettes[0].muted), "palette A meter fill present");

    setPaletteIdx(1);
    await setup.waitFor(async () => fgOf("Models") === SharedRGBA.fromHex(palettes[1].text).toInts().join(","));
    assert.equal(fgOf("Input"), SharedRGBA.fromHex(palettes[1].muted).toInts().join(","), "palette B muted after the switch");
    assert.equal(fgOf("Go share"), SharedRGBA.fromHex(palettes[1].muted).toInts().join(","), "share label follows too");
    assert.ok(bgPresent(palettes[1].muted), "palette B meter fill after the switch");
    assert.ok(frameHas(setup, "Input"), "fold state preserved across the theme change: body still expanded");

    // The header click handler still works after repainting leaves.
    const headerRow = setup.captureCharFrame().split("\n").findIndex((l) => l.includes("Models"));
    assert.ok(headerRow >= 0);
    await setup.mockMouse.click(1, headerRow);
    await setup.waitForFrame((f) => !f.includes("Input"));
    await setup.mockMouse.click(1, headerRow);
    await setup.waitForFrame((f) => f.includes("Input"));
    assert.equal(fgOf("Input"), SharedRGBA.fromHex(palettes[1].muted).toInts().join(","), "repainted on return, still palette B");
  } finally {
    setup.renderer.destroy();
  }
});

test("B6: a deferred visibility probe never shows cost, and a late answer for the old session is dropped", async () => {
  const stub = makeKiloStubApi();
  let resolveSesOne;
  const sesOneProbe = new Promise((resolve) => {
    resolveSesOne = resolve;
  });
  stub.control.visibilityBySession = {
    ses_one: () => sesOneProbe,
    ses_two: async () => ({ data: { status: "visible" }, error: undefined }),
  };
  await kiloEntry.default.tui(stub.api, { sidebar: true, statusline: true, sidebar_mode: "integrated" });
  const registration = stub.slotRegistrations.find((r) => "sidebar_content" in r.slots);
  const slot = registration.slots.sidebar_content;
  const theme = makeFakeTheme(kiloEntry.RGBA);
  const [sessionId, setSessionId] = kiloEntry.createSignal("ses_one");
  const setup = await kiloEntry.testRender(
    () =>
      kiloEntry.jsx("box", {
        flexDirection: "column",
        children: kiloEntry.reactiveChild(() => slot({ theme }, { session_id: sessionId() })),
      }),
    { width: 72, height: 30 },
  );
  setup.renderer.start();
  await setup.renderOnce();
  try {
    await setup.waitForFrame((f) => f.includes("mimo-v2.6-pro") && f.includes("Input"));
    await setup.waitForVisualIdle();
    assert.equal(frameHas(setup, "$0.50"), false, "unknown visibility (probe still in flight) means hidden -- no flash of dollars");
    assert.equal(frameHas(setup, "Cost"), false, "and no Cost header while unknown");

    setSessionId("ses_two");
    await setup.waitForFrame((f) => f.includes("$0.50"));

    resolveSesOne({ data: { status: "restricted" }, error: undefined });
    await new Promise((r) => setTimeout(r, 150));
    await setup.waitForVisualIdle();
    assert.ok(frameHas(setup, "$0.50"), "the late ses_one answer was dropped by the session guard, ses_two's visible stands");
  } finally {
    setup.renderer.destroy();
    for (const d of stub.disposers) await d();
  }
});

test("B6: restricted applies even when the usage beside it is stale (on the slow probe cadence, not step-finish)", async () => {
  const stub = makeKiloStubApi();
  // Capture the panel's slow visibility interval (30s) so the test can fire
  // the next scheduled probe without waiting for it.
  const realSetInterval = globalThis.setInterval;
  const captured = [];
  globalThis.setInterval = (fn, ms, ...args) => {
    captured.push({ fn: () => fn(...args), ms });
    return realSetInterval(fn, ms, ...args);
  };
  let setup;
  try {
    ({ setup } = await mountIntegratedPanelKilo(stub));
  } finally {
    globalThis.setInterval = realSetInterval;
  }
  try {
    await setup.waitForFrame((f) => f.includes("$0.50"));
    stub.control.usage = "fail";
    stub.control.visibility = { status: "restricted" };
    fireStepFinish(stub);
    await new Promise((r) => setTimeout(r, 150));
    await setup.waitForVisualIdle();
    assert.ok(frameHas(setup, "$0.50"), "step-finish does not re-probe visibility: cost still shown from the last answer");

    const probeTick = captured.find((c) => c.ms === 30_000)?.fn;
    assert.ok(probeTick, "the panel must schedule its slow visibility probe");
    probeTick();
    await setup.waitForFrame((f) => f.includes("mimo-v2.6-pro") && !f.includes("$0.50"));
    const frame = setup.captureCharFrame();
    assert.ok(frame.includes("Input"), "stale usage still renders after the failed refetch");
    assert.equal(frame.includes("Cost"), false, "but the interval probe's restricted answer hides cost");

    // A failed later probe keeps the last known answer (here: hidden stays
    // hidden; and a definitive visible must survive a throw).
    stub.control.visibility = "throws";
    probeTick();
    await new Promise((r) => setTimeout(r, 120));
    await setup.waitForVisualIdle();
    assert.equal(frameHas(setup, "$0.50"), false, "failed later probe keeps the last known (hidden) answer");
  } finally {
    setup.renderer.destroy();
    for (const d of stub.disposers) await d();
  }
});

// --- B7: the opencode slots must not rebuild on a session-list change ---
//
// The provider resolver reads `state.session.get(sessionID)`. Modelled here
// the way the reviewer reproduced the collapse: a sorted-array store behind
// a signal, so inserting a session that sorts earlier shifts every index
// and re-notifies every reader. With the gate read in the slot's function
// child, that insert rebuilt the panel element and the expanded models
// section remounted collapsed. Behind the boolean memo, visibility is
// unchanged and the panel -- and its fold state -- survives.

test("B7: inserting a session into the sorted store does not collapse the expanded models section", async () => {
  const { createSignal: ocSignal, testRender: ocTestRender, jsx: ocJsx } = opencodeEntry;
  const [sessions, setSessions] = ocSignal([
    { id: "ses_stub", model: { providerID: "opencode-go" } },
  ]);
  const messages = [
    { id: "m1", sessionID: "ses_stub", role: "user" },
    {
      id: "m2",
      sessionID: "ses_stub",
      role: "assistant",
      providerID: "opencode-go",
      modelID: "mimo-v2.6-pro",
      cost: 0.5,
      tokens: { input: 800, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    {
      id: "m3",
      sessionID: "ses_stub",
      role: "assistant",
      providerID: "opencode-go",
      modelID: "qwen3-max",
      cost: 0.25,
      tokens: { input: 400, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  ];
  const kv = new Map();
  const slotRegistrations = [];
  const disposers = [];
  const api = {
    kv: {
      get(key, fallback) {
        return kv.has(key) ? kv.get(key) : fallback;
      },
      set(key, value) {
        kv.set(key, value);
      },
    },
    slots: {
      register(registration) {
        slotRegistrations.push(registration);
        return `slot-${slotRegistrations.length}`;
      },
    },
    keymap: {
      registerLayer() {
        return () => {};
      },
    },
    command: {
      register() {
        return () => {};
      },
    },
    event: {
      on() {
        return () => {};
      },
    },
    lifecycle: {
      onDispose(fn) {
        disposers.push(fn);
        return () => {};
      },
    },
    route: { current: { name: "session" } },
    client: {
      app: {
        async log() {},
      },
    },
    state: {
      config: { model: "opencode-go/mimo-v2.6-pro" },
      provider: [],
      session: {
        get(id) {
          return sessions().find((s) => s.id === id);
        },
        messages() {
          return messages;
        },
      },
    },
  };

  await opencodeEntry.default.tui(api, { sidebar: true, statusline: true });
  const registration = slotRegistrations.find((r) => "sidebar_content" in r.slots);
  assert.ok(registration, "the sidebar slot must be registered");
  const slot = registration.slots.sidebar_content;
  const theme = makeFakeTheme(opencodeEntry.RGBA);
  const setup = await ocTestRender(
    () =>
      ocJsx("box", {
        flexDirection: "column",
        children: slot({ theme }, { session_id: "ses_stub" }),
      }),
    { width: 52, height: 30 },
  );
  setup.renderer.start();
  await setup.renderOnce();
  try {
    await setup.waitForFrame((f) => f.includes("Top Go models"));
    // The expanded row carries the full (width-truncated) model name; the
    // collapsed mix line carries only the short name ("mimo 67%").
    assert.equal(frameHas(setup, "mimo-v2.6"), false, "collapsed at first: only the mix line, no full model rows");

    const headerRow = setup.captureCharFrame().split("\n").findIndex((l) => l.includes("Top Go models"));
    assert.ok(headerRow >= 0, "the models header is on screen");
    await setup.mockMouse.click(1, headerRow);
    await setup.waitForFrame((f) => f.includes("mimo-v2.6"));
    assert.ok(frameHas(setup, "mimo-v2.6"), "expanded: the full model rows render");

    // Insert a session that sorts BEFORE ses_stub, shifting the array the
    // provider resolver reads through.
    setSessions([
      { id: "ses_aaa", model: { providerID: "opencode-go" } },
      { id: "ses_stub", model: { providerID: "opencode-go" } },
    ]);
    await new Promise((r) => setTimeout(r, 150));
    await setup.waitForVisualIdle();
    assert.ok(
      frameHas(setup, "mimo-v2.6"),
      "the expanded section survives a session-list insert (a rebuild would remount it collapsed, leaving only the short mix line)",
    );
    assert.ok(frameHas(setup, "Go Usage"), "and the panel itself is still mounted");
  } finally {
    setup.renderer.destroy();
    for (const d of disposers) await d();
  }
});

// --- Round 2: serialised ownership, dispose ordering, kv readiness ---
//
// The gated stub follows the real Kilo semantics the reviewer confirmed:
// activate/deactivate set `enabled` synchronously, finish loading later,
// and activate resolves true even if a concurrent deactivate disposed the
// panel meanwhile. Overlapping unsynchronised syncs strand the panel off
// with flag=false under exactly those semantics.

function makeGatedPanelStub({ enabled = true, flag = undefined } = {}) {
  const kv = new Map();
  if (flag !== undefined) kv.set(RETIRED_KEY, flag);
  const events = [];
  const pending = [];
  const state = { enabled };
  const gate = (kind, apply) => {
    events.push(kind);
    apply();
    return new Promise((resolve) => {
      pending.push({ kind, resolve: () => resolve(true) });
    });
  };
  const api = {
    kv: {
      get(key, fallback) {
        return kv.has(key) ? kv.get(key) : fallback;
      },
      set(key, value) {
        events.push(`kv:${key}=${String(value)}`);
        kv.set(key, value);
      },
    },
    client: { app: { async log() {} } },
    plugins: {
      list() {
        return [{ id: PANEL_ID, enabled: state.enabled, active: state.enabled }];
      },
      activate() {
        return gate("activate", () => {
          state.enabled = true;
        });
      },
      deactivate() {
        return gate("deactivate", () => {
          state.enabled = false;
        });
      },
    },
  };
  const releaseAll = async () => {
    for (let i = 0; i < 50 && pending.length > 0; i += 1) {
      const next = pending.shift();
      next.resolve();
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  return { api, kv, events, pending, state, releaseAll };
}

const { markHostPanelDisposed } = shared;

test("round2: overlapping syncs serialise and coalesce to the latest want (off then on)", async () => {
  const stub = makeGatedPanelStub({ enabled: true });
  const p1 = syncHostPanelOwnership(stub.api, PANEL_ID, false);
  const p2 = syncHostPanelOwnership(stub.api, PANEL_ID, true);
  const p3 = syncHostPanelOwnership(stub.api, PANEL_ID, false);
  const p4 = syncHostPanelOwnership(stub.api, PANEL_ID, true);
  await stub.releaseAll();
  const results = await Promise.all([p1, p2, p3, p4]);
  assert.deepStrictEqual(stub.events, [
    `kv:${RETIRED_KEY}=true`,
    "deactivate",
    "activate",
    `kv:${RETIRED_KEY}=false`,
  ]);
  assert.equal(stub.state.enabled, true, "ends on: the latest want won, applied after the in-flight switch settled");
  assert.equal(stub.kv.get(RETIRED_KEY), false);
  assert.deepStrictEqual(results, [true, true, true, true], "every coalesced caller settles with the chain's end state");
});

test("round2: overlapping syncs serialise in the other direction (on then off)", async () => {
  const stub = makeGatedPanelStub({ enabled: false, flag: true });
  const p1 = syncHostPanelOwnership(stub.api, PANEL_ID, true);
  const p2 = syncHostPanelOwnership(stub.api, PANEL_ID, false);
  await stub.releaseAll();
  await Promise.all([p1, p2]);
  assert.deepStrictEqual(stub.events, ["activate", `kv:${RETIRED_KEY}=false`, `kv:${RETIRED_KEY}=true`, "deactivate"]);
  assert.equal(stub.state.enabled, false);
  assert.equal(stub.kv.get(RETIRED_KEY), true, "our latest retirement stands claimed");
});

test("round2: activate answering true for a panel that is not really on never clears the claim", async () => {
  const stub = makePanelStub({ enabled: false, flag: true });
  // Host semantics: activate resolves true even though a concurrent
  // deactivate disposed the panel while it loaded -- enabled stays false.
  stub.api.plugins.activate = async () => {
    stub.events.push("activate");
    stub.state.enabled = false;
    return true;
  };
  const nowEnabled = await syncHostPanelOwnership(stub.api, PANEL_ID, true);
  assert.equal(nowEnabled, false, "the re-read registry, not activate's true, decides");
  assert.equal(stub.kv.get(RETIRED_KEY), true, "claim kept: the panel is still ours to restore");
});

test("round2: a hanging switch times out and does not block the chain", async () => {
  const stub = makePanelStub({ enabled: true });
  stub.api.plugins.deactivate = async () => {
    stub.events.push("deactivate");
    stub.state.enabled = false;
    return new Promise(() => {}); // never settles
  };
  const started = Date.now();
  const nowEnabled = await syncHostPanelOwnership(stub.api, PANEL_ID, false, { timeoutMs: 60 });
  assert.ok(Date.now() - started < 2000, "the sync settled on the timeout, not on the hanging switch");
  assert.equal(nowEnabled, false);
  stub.api.plugins.activate = async () => {
    stub.events.push("activate");
    stub.state.enabled = true;
    return true;
  };
  assert.equal(await syncHostPanelOwnership(stub.api, PANEL_ID, true, { timeoutMs: 60 }), true, "the next sync runs freely behind the abandoned one");
});

test("a switch timeout frees the chain even when the host log hangs too", async () => {
  const stub = makePanelStub({ enabled: true });
  stub.api.client.app.log = () => new Promise(() => {});
  stub.api.plugins.deactivate = () => new Promise(() => {});
  const outcome = await Promise.race([
    syncHostPanelOwnership(stub.api, PANEL_ID, false, { timeoutMs: 40 }).then(() => "settled"),
    new Promise((resolve) => setTimeout(() => resolve("stuck"), 2000)),
  ]);
  assert.equal(outcome, "settled");
});

test("round2: dispose restore enqueues last behind an in-flight switch, and later ordinary syncs return early", async () => {
  const stub = makeGatedPanelStub({ enabled: true });
  const retiring = syncHostPanelOwnership(stub.api, PANEL_ID, false);
  markHostPanelDisposed(stub.api, PANEL_ID);
  const restoring = syncHostPanelOwnership(stub.api, PANEL_ID, true, { restore: true });
  await stub.releaseAll();
  assert.equal(await restoring, true);
  await retiring;
  const lateOrdinary = await syncHostPanelOwnership(stub.api, PANEL_ID, false);
  assert.equal(lateOrdinary, true, "an ordinary sync after disposal reports current state without enqueueing");
  assert.deepStrictEqual(stub.events, [
    `kv:${RETIRED_KEY}=true`,
    "deactivate",
    "activate",
    `kv:${RETIRED_KEY}=false`,
  ]);
  assert.equal(stub.state.enabled, true, "the dispose restore was the last writer");
  assert.equal(stub.kv.get(RETIRED_KEY), false);
});

test("round2: kv not ready is unreadable -- no switch, no flag write -- until ready", async () => {
  const stub = makePanelStub({ enabled: true });
  stub.api.kv.ready = false;
  assert.equal(await syncHostPanelOwnership(stub.api, PANEL_ID, false), true, "reports current state");
  assert.deepStrictEqual(stub.events, [], "nothing switched, nothing written while kv loads");
  assert.equal(stub.kv.has(RETIRED_KEY), false);
  stub.api.kv.ready = true;
  assert.equal(await syncHostPanelOwnership(stub.api, PANEL_ID, false), false);
  assert.equal(stub.state.enabled, false);
  assert.equal(stub.kv.get(RETIRED_KEY), true);
});

test("round2: the Kilo band effect waits for kv readiness, then syncs (user-disabled panel respected)", async () => {
  const stub = makeKiloStubApi({ panelEnabled: false, flag: false });
  const [ready, setReady] = kiloEntry.createSignal(false);
  Object.defineProperty(stub.api.kv, "ready", { get: () => ready(), configurable: true });
  const { setup } = await mountIntegratedPanelKilo(stub);
  try {
    await setup.waitForFrame((f) => f.includes("Session Tokens"));
    await setup.waitForVisualIdle();
    assert.equal(stub.state.panelEnabled, false, "panel stays off: kv not ready, and the flag says the user chose off");
    assert.equal(stub.kv.get(RETIRED_KEY), false, "no claim write happened on the fallback read");

    // Flip the panel on underneath (as if the user re-enabled it while kv
    // loaded): once ready, the band effect reruns and retires it, claimed.
    stub.state.panelEnabled = true;
    setReady(true);
    await new Promise((r) => setTimeout(r, 200));
    await setup.waitForVisualIdle();
    assert.equal(stub.state.panelEnabled, false, "after ready the effect reruns and the band retires the panel");
    assert.equal(stub.kv.get(RETIRED_KEY), true, "claimed by us this time");
  } finally {
    setup.renderer.destroy();
    for (const d of stub.disposers) await d();
  }
});

test("round2: sidebar-off init restore defers until kv ready, and leaks nothing after dispose", async () => {
  const stub = makeKiloStubApi({ panelEnabled: false, flag: true });
  stub.api.kv.ready = false;
  await kiloEntry.default.tui(stub.api, { sidebar: false, statusline: true, sidebar_mode: "integrated" });
  await settle();
  assert.equal(stub.state.panelEnabled, false, "not restored while kv is not ready (a write would be overwritten by the load)");
  stub.api.kv.ready = true;
  await settle();
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(stub.state.panelEnabled, true, "restored once ready");
  assert.equal(stub.kv.get(RETIRED_KEY), false);
  for (const d of stub.disposers) await d();

  const gone = makeKiloStubApi({ panelEnabled: false, flag: true });
  gone.api.kv.ready = false;
  await kiloEntry.default.tui(gone.api, { sidebar: false, statusline: true, sidebar_mode: "integrated" });
  for (const d of gone.disposers) await d();
  gone.api.kv.ready = true;
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(gone.state.panelEnabled, false, "disposed before ready: the deferred watcher was cleared, nothing fires after dispose");
  assert.equal(gone.kv.get(RETIRED_KEY), true);
});

test("round2: sidebar-off init migration follows the persisted mode", async () => {
  const standalone = makeKiloStubApi({ panelEnabled: false, flag: undefined });
  await kiloEntry.default.tui(standalone.api, { sidebar: false, statusline: true, sidebar_mode: "standalone" });
  await settle();
  assert.equal(standalone.state.panelEnabled, false, "standalone + absent claim: not ours, stays off");
  assert.equal(standalone.kv.get(RETIRED_KEY), false, "recorded as the user's choice");
  for (const d of standalone.disposers) await d();

  const integrated = makeKiloStubApi({ panelEnabled: false, flag: undefined });
  await kiloEntry.default.tui(integrated.api, { sidebar: false, statusline: true, sidebar_mode: "integrated" });
  await settle();
  assert.equal(integrated.state.panelEnabled, true, "integrated + absent claim: an older version's retirement, restored once");
  assert.equal(integrated.kv.get(RETIRED_KEY), false);
  for (const d of integrated.disposers) await d();
});

test("round2: an effect firing after dispose cannot re-retire the panel", async () => {
  const stub = makeKiloStubApi({ panelEnabled: true });
  const { setup } = await mountIntegratedPanelKilo(stub);
  try {
    await setup.waitForFrame((f) => f.includes("Session Tokens"));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(stub.state.panelEnabled, false, "the band retired the host panel while running");
    assert.equal(stub.kv.get(RETIRED_KEY), true);

    await stub.disposers[0]();
    assert.equal(stub.state.panelEnabled, true, "dispose restored it, last writer in the chain");

    // Kilo awaits onDispose with the band still mounted, so its effect can
    // fire during/after disposal. Fold the sidebar twice (off, then back on
    // -- the second would retire the panel again without the disposed gate).
    const toggle = stub.allCommands().find((c) => c.name === "oc-go-usage-display.toggle-sidebar");
    assert.ok(toggle, "the sidebar toggle command must be registered");
    toggle.run();
    await settle();
    toggle.run();
    await settle();
    assert.equal(stub.state.panelEnabled, true, "post-dispose effect firings switch nothing");
    assert.equal(stub.kv.get(RETIRED_KEY), false);
  } finally {
    setup.renderer.destroy();
    for (const d of stub.disposers) await d();
  }
});

test("round2: unrelated message-store changes do not sync the host panel (boolean memo)", async () => {
  const stub = makeKiloStubApi({ panelEnabled: true });
  let listCalls = 0;
  const realList = stub.api.plugins.list;
  stub.api.plugins.list = () => {
    listCalls += 1;
    return realList();
  };
  const [messages, setMessages] = kiloEntry.createSignal([]);
  stub.api.state.session.messages = () => messages();
  const { setup } = await mountIntegratedPanelKilo(stub);
  try {
    await setup.waitForFrame((f) => f.includes("Session Tokens"));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(stub.state.panelEnabled, false, "band retired the panel on mount");
    listCalls = 0;
    // Same provider, fresh array identity: bandState recomputes a fresh
    // object, but the boolean wantEnabled is unchanged.
    setMessages([
      { id: "m1", sessionID: "ses_stub", role: "assistant", providerID: "opencode-go", modelID: "mimo-v2.6-pro", tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0 },
    ]);
    await new Promise((r) => setTimeout(r, 200));
    await setup.waitForVisualIdle();
    assert.equal(listCalls, 0, "no sync ran for an unrelated message-store change");
    assert.equal(stub.state.panelEnabled, false);
  } finally {
    setup.renderer.destroy();
    for (const d of stub.disposers) await d();
  }
});
