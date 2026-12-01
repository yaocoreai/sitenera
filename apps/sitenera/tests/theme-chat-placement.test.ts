import assert from "node:assert/strict";
import test from "node:test";
import { compactDockButton, placeBubble, placeLauncher, placePanel } from "@platform/theme/chat/placement.ts";

const desktop = { left: 16, top: 16, right: 1264, bottom: 704 };
const rightAnchor = { left: 1208, top: 648, right: 1264, bottom: 704 };
const shortcuts = { left: 1208, top: 512, right: 1264, bottom: 636 };

test("default desktop chat stays below the shortcuts and opens to their left", () => {
  assert.deepEqual(placeLauncher(1208, 648, desktop, [shortcuts]), { left: 1208, top: 648 });
  const panel = placePanel(rightAnchor, desktop, [shortcuts], "auto");
  assert.equal(panel.mode, "left");
  assert.equal(panel.width, 400);
  assert.ok(panel.left + panel.width + 12 <= shortcuts.left);
});

test("chat reverses an unavailable preference and retains a usable current side", () => {
  assert.equal(placePanel(rightAnchor, desktop, [], "right").mode, "left");
  const center = { left: 604, top: 648, right: 660, bottom: 704 };
  assert.equal(placePanel(center, desktop, [], "left", "right").mode, "right");
});

test("chat shrinks before switching to a sheet and keeps the sheet in the visual viewport", () => {
  const narrow = { left: 16, top: 100, right: 359, bottom: 560 };
  const anchor = { left: 303, top: 504, right: 359, bottom: 560 };
  assert.equal(placePanel(anchor, narrow, [], "auto").mode, "sheet");
  const panel = placePanel(anchor, { ...narrow, left: 0 }, [], "auto");
  assert.equal(panel.mode, "left");
  assert.equal(panel.width, 291);
  const sheet = placePanel(anchor, narrow, [], "auto");
  assert.equal(sheet.left, narrow.left);
  assert.equal(sheet.top + sheet.height, narrow.bottom);
});

test("a dock collision shifts the launcher to the nearest usable height", () => {
  assert.deepEqual(placeLauncher(1208, 565, desktop, [shortcuts]), { left: 1208, top: 648 });
});

test("a chat preview follows the launcher edge and clears nearby shortcuts", () => {
  const leftAnchor = { ...rightAnchor, left: 16, right: 72 };
  assert.equal(placeBubble(rightAnchor, desktop, [shortcuts])?.side, "left");
  assert.equal(placeBubble(leftAnchor, desktop, [])?.side, "right");
  const center = { left: 604, top: 648, right: 660, bottom: 704 };
  const blocker = { left: 330, top: 648, right: 592, bottom: 704 };
  assert.equal(placeBubble(center, desktop, [blocker])?.side, "right");
  const narrow = { left: 16, right: 359, top: 16, bottom: 704 };
  const dragged = { left: 165, right: 209, top: 648, bottom: 692 };
  assert.equal(placeBubble(dragged, narrow, [])?.side, "above");
});

test("compact chat uses a smaller dock and leaves page content visible above the sheet", () => {
  const phone = { left: 16, right: 374, top: 16, bottom: 828 };
  assert.deepEqual(placeLauncher(400, 900, phone, [], compactDockButton), { left: 330, top: 784 });
  const anchor = { left: 330, right: 374, top: 784, bottom: 828 };
  const panel = placePanel(anchor, phone, [], "auto", undefined, true);
  assert.equal(panel.mode, "sheet");
  assert.ok(panel.height <= (phone.bottom - phone.top) * 0.7);
  assert.equal(panel.top + panel.height, phone.bottom);
  const keyboardViewport = { ...phone, top: 420, bottom: 720 };
  const keyboardPanel = placePanel(anchor, keyboardViewport, [], "auto", undefined, true);
  assert.equal(keyboardPanel.top, keyboardViewport.top);
  assert.equal(keyboardPanel.top + keyboardPanel.height, keyboardViewport.bottom);
});

test("a taller message preview stays inside the viewport", () => {
  const viewport = { left: 16, top: 16, right: 359, bottom: 704 };
  const anchor = { left: 315, top: 660, right: 359, bottom: 704 };
  const panel = placeBubble(anchor, viewport, [], 138);
  assert.equal(panel?.side, "left");
  assert.equal(panel?.height, 138);
  assert.equal((panel?.top ?? 0) + 138, viewport.bottom);
});

test("a message preview respects the configured width and the viewport", () => {
  assert.equal(placeBubble(rightAnchor, desktop, [])?.width, 288);
  assert.equal(placeBubble(rightAnchor, desktop, [], 54, 420)?.width, 420);
  assert.equal(placeBubble(rightAnchor, desktop, [], 54, 120)?.width, 120);
  const phone = { left: 16, right: 374, top: 16, bottom: 828 };
  const anchor = { left: 330, right: 374, top: 784, bottom: 828 };
  assert.equal(placeBubble(anchor, phone, [], 54, 420)?.width, 302);
});

test("a message preview narrows beside the launcher when a shortcut bounds its lane", () => {
  const blocker = { left: 870, right: 945, top: 620, bottom: 704 };
  const bubble = placeBubble(rightAnchor, desktop, [blocker], 54, 420);
  assert.equal(bubble?.side, "left");
  assert.equal(bubble?.left, 957);
  assert.equal(bubble?.width, 239);
});

test("a subpixel reduction in the dock gap does not reverse the launcher order", () => {
  const shiftedShortcuts = { ...shortcuts, top: shortcuts.top + 0.6875, bottom: shortcuts.bottom + 0.6875 };
  assert.deepEqual(placeLauncher(rightAnchor.left, rightAnchor.top, desktop, [shiftedShortcuts]), {
    left: rightAnchor.left,
    top: rightAnchor.top,
  });
  assert.equal(placePanel(rightAnchor, desktop, [shiftedShortcuts], "auto").mode, "left");
});

test("a crowded visual viewport can drop the preferred gap to avoid a real overlap", () => {
  const zoomed = { left: 16, top: 16, right: 164, bottom: 155 };
  const menu = { left: 31, top: 16, right: 164, bottom: 105 };
  assert.deepEqual(placeLauncher(120, 100, zoomed, [menu], compactDockButton), { left: 120, top: 105 });
});
