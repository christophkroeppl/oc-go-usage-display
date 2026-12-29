import { test } from "node:test";
import assert from "node:assert/strict";
import { waitForUsageSurfaces } from "../helpers/tui.js";

const WAIT = { statusline: /Go 5h/, sidebar: /Go Usage/, intervalMs: 10, toggleGraceMs: 100, timeoutMs: 20000 };

function fakeSession({ blankMs }) {
  const startedAt = Date.now();
  const isDrawn = () => Date.now() - startedAt >= blankMs;
  const session = {
    keysWhileBlank: 0,
    toggles: 0,
    capture: () => (isDrawn() ? `Go 5h 42%${session.toggles % 2 === 1 ? "\nGo Usage" : ""}` : "\n\n"),
    sendKeys: () => {
      if (isDrawn()) session.toggles += 1;
      else session.keysWhileBlank += 1;
    },
  };
  return session;
}

test("waitForUsageSurfaces sends no toggle to a blank pane and opens the sidebar once it is drawn", async () => {
  const session = fakeSession({ blankMs: 600 });
  const screen = await waitForUsageSurfaces(session, WAIT);
  assert.match(screen, /Go Usage/);
  assert.equal(session.keysWhileBlank, 0);
  assert.equal(session.toggles, 1);
});
