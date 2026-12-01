import assert from "node:assert/strict";
import test from "node:test";
import { canvasCardWidth, canvasCenteredRowView, canvasComparisonPositions, canvasFitBoardView, canvasFrameSize, canvasOpeningView, canvasPageLength, canvasPreviewAdvance, canvasPreviewRendered, canvasPreviewSync, canvasViewTopGap } from "@admin/features/cms/theme/canvas/frame.ts";

test("canvas page length accepts only the page-length message", () => {
  assert.equal(canvasPageLength({ type: "cms.preview.page-length", version: 1, height: 2400.2 }), 2401);
  assert.equal(canvasPageLength({ type: "cms.preview.resize", version: 1, height: 2400 }), undefined);
  assert.equal(canvasPageLength({ type: "cms.preview.page-length", version: 2, height: 2400 }), undefined);
  assert.equal(canvasPageLength({ type: "cms.preview.page-length", version: 1, height: 4 }), undefined);
  assert.equal(canvasPageLength(null), undefined);
});

test("canvas opening view centers the current page and leaves a top gap", () => {
  assert.deepEqual(canvasOpeningView(1000, { x: 0, y: 0 }), {
    x: 500 - canvasCardWidth / 2,
    y: canvasViewTopGap,
  });
  assert.deepEqual(canvasOpeningView(1000, { x: 480, y: 40 }, 2), {
    x: 500 - (480 + canvasCardWidth / 2) * 2,
    y: canvasViewTopGap - 80,
  });
});

test("canvas centers an added window in both axes at the current scale", () => {
  assert.deepEqual(canvasCenteredRowView({ width: 1000, height: 800 }, { x: 480, y: 300, height: 500 }, 0.5), {
    x: 500 - (480 + canvasCardWidth / 2) * 0.5,
    y: 400 - (300 + 250) * 0.5,
    scale: 0.5,
  });
});

test("canvas camera uses a component window's responsive width", () => {
  assert.deepEqual(canvasOpeningView(1000, { x: 0, y: 0, width: 377 }), {
    x: 500 - 377 / 2,
    y: canvasViewTopGap,
  });
  assert.deepEqual(canvasCenteredRowView({ width: 1000, height: 800 }, { x: 0, y: 0, height: 400, width: 377 }), {
    x: 500 - 377 / 2,
    y: 400 - 200,
    scale: 1,
  });
  const fitted = canvasFitBoardView({ width: 1000, height: 800 }, [
    { x: 0, y: 0, height: 400, width: 377 },
  ]);
  assert.ok(fitted);
  assert.equal(fitted.x + 377 / 2 * fitted.scale, 500);
});

test("canvas fits and centers every arranged window with padding", () => {
  const view = canvasFitBoardView({ width: 1000, height: 800 }, [
    { x: -480, y: 0, height: 500 },
    { x: 0, y: 520, height: 300 },
  ]);
  assert.ok(view);
  assert.equal(view.scale, Math.min((1000 - 64) / (480 + canvasCardWidth), (800 - 64) / 820));
  assert.equal(view.x + (-480 + (480 + canvasCardWidth) / 2) * view.scale, 500);
  assert.equal(view.y + (820 / 2) * view.scale, 400);
  assert.equal(canvasFitBoardView({ width: 1000, height: 800 }, []), undefined);
});

test("canvas frame grows to the page length without a display cap", () => {
  const frame = canvasFrameSize(1440, 900, 4800);
  assert.equal(frame.width, 1440);
  assert.equal(frame.height, 4800);
  assert.equal(frame.scale, canvasCardWidth / 1440);
  assert.equal(frame.displayHeight, Math.round(4800 * frame.scale));
  assert.ok(frame.displayHeight > 900);

  const fallback = canvasFrameSize(1440, 900);
  assert.equal(fallback.height, 900);
  assert.equal(fallback.displayHeight, Math.round(900 * fallback.scale));
});

test("canvas keeps sending a higher revision when the theme draft changes", () => {
  let sync = canvasPreviewSync();
  const first = canvasPreviewAdvance(sync, { signature: "theme-a", shownRevision: 0 });
  assert.equal(first.revision, 1);
  sync = first.sync;
  assert.equal(canvasPreviewAdvance(sync, { signature: "theme-b", shownRevision: 0 }).revision, 0);
  const painted = canvasPreviewRendered(sync, { revision: 1, signature: "theme-a" });
  assert.equal(painted.revision, 0);
  sync = painted.sync;
  const next = canvasPreviewAdvance(sync, { signature: "theme-b", shownRevision: 1 });
  assert.equal(next.revision, 2);
  assert.notEqual(next.revision, 1);
  sync = next.sync;
  const queued = canvasPreviewRendered(sync, { revision: 1, signature: "theme-c" });
  assert.equal(queued.revision, 0);
  const followed = canvasPreviewRendered(sync, { revision: 2, signature: "theme-c" });
  assert.equal(followed.revision, 3);
});


test("size comparison positions smaller cards on the left without moving the selected card", () => {
  const phone = { key: "mobile", viewportWidth: 375, height: 812, cardWidth: 377 };
  const tablet = { key: "tablet", viewportWidth: 768, height: 1024, cardWidth: 448 };
  const desktop = { key: "desktop", viewportWidth: 1440, height: 900, cardWidth: 448 };

  assert.deepEqual(canvasComparisonPositions(tablet, [desktop, phone], 0, 32), [
    { item: phone, x: -409 },
    { item: desktop, x: 480 },
  ]);
  assert.deepEqual(canvasComparisonPositions(desktop, [tablet, phone], 480, 32), [
    { item: phone, x: -409 },
    { item: tablet, x: 0 },
  ]);
  assert.deepEqual(canvasComparisonPositions(phone, [desktop, tablet], 100, 32), [
    { item: tablet, x: 509 },
    { item: desktop, x: 989 },
  ]);
});
