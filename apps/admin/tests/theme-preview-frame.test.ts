import assert from "node:assert/strict";
import test from "node:test";
import { assignPreviewFrameUrl, shownPreviewFrame } from "@admin/features/cms/theme/components/preview-frame-buffer.ts";

test("a revealed preview stays visible while its frame still has that address", () => {
  const revealed = { url: "https://preview.example/a", frame: 0 as const };
  assert.equal(shownPreviewFrame(revealed, ["https://preview.example/a", undefined]), 0);
  assert.equal(shownPreviewFrame(revealed, ["https://preview.example/a", "https://preview.example/b"]), 0);
  assert.equal(shownPreviewFrame(revealed, ["https://preview.example/b", "https://preview.example/a"]), -1);
  assert.equal(shownPreviewFrame({ frame: -1 }, [undefined, undefined]), -1);
});

test("the next preview address loads in the hidden frame", () => {
  const current = "https://preview.example/desktop";
  const next = "https://preview.example/mobile";
  assert.deepEqual(assignPreviewFrameUrl([undefined, undefined], -1, current), [current, undefined]);
  assert.deepEqual(assignPreviewFrameUrl([current, undefined], 0, next), [current, next]);
  assert.equal(assignPreviewFrameUrl([current, next], 0, next), undefined);
  assert.deepEqual(assignPreviewFrameUrl([current, next], 1, next), [next, next]);
  assert.equal(assignPreviewFrameUrl([next, next], 1, next), undefined);
});
