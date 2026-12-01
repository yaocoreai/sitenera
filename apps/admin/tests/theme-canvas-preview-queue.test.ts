import assert from "node:assert/strict";
import test from "node:test";
import { createCanvasPreviewLoadQueue } from "@admin/features/cms/theme/canvas/preview-load-queue.ts";

test("canvas preview admission is bounded and skips cancelled work", () => {
  const enqueue = createCanvasPreviewLoadQueue(2);
  const active = new Map<string, () => void>();
  const request = (key: string) => enqueue((complete) => active.set(key, complete));
  request("first");
  const cancelSecond = request("second");
  const cancelThird = request("third");
  request("fourth");
  request("fifth");

  assert.deepEqual([...active.keys()], ["first", "second"]);
  cancelThird();
  active.get("first")?.();
  active.get("first")?.();
  assert.deepEqual([...active.keys()], ["first", "second", "fourth"]);
  cancelSecond();
  assert.deepEqual([...active.keys()], ["first", "second", "fourth", "fifth"]);
  active.get("fourth")?.();
  active.get("fifth")?.();
});

test("an unresponsive preview releases its slot", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const enqueue = createCanvasPreviewLoadQueue(1);
  const started: string[] = [];
  const cancel = enqueue(() => started.push("stalled"));
  enqueue((complete) => {
    started.push("waiting");
    complete();
  });

  assert.deepEqual(started, ["stalled"]);
  t.mock.timers.tick(5_000);
  cancel();
  assert.deepEqual(started, ["stalled", "waiting"]);
});
