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
