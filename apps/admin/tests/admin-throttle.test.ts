import assert from "node:assert/strict";
import test from "node:test";
import { throttleLatest, type ThrottleSchedule } from "@admin/common/utils/throttle.ts";

function manualSchedule() {
  let queued: (() => void) | undefined;
  let scheduled = 0;
  const schedule: ThrottleSchedule = (run) => {
    assert.equal(queued, undefined);
    scheduled += 1;
    queued = run;
    return {
      cancel: () => {
        queued = undefined;
      },
    };
  };
  return {
    schedule,
    flush() {
      const run = queued;
      queued = undefined;
      run?.();
    },
    scheduled: () => scheduled,
  };
}

test("throttle keeps the latest value submitted inside one interval", () => {
  const emitted: string[] = [];
  const clock = manualSchedule();
  const throttle = throttleLatest(200, (value: string) => emitted.push(value), clock.schedule);
  throttle.submit("a");
  throttle.submit("ab");
  throttle.submit("about");
  assert.deepEqual(emitted, []);
  assert.equal(clock.scheduled(), 1);
  clock.flush();
  assert.deepEqual(emitted, ["about"]);
  assert.equal(clock.scheduled(), 1);
});

test("throttle starts another interval after the previous value is emitted", () => {
  const emitted: string[] = [];
  const clock = manualSchedule();
  const throttle = throttleLatest(200, (value: string) => emitted.push(value), clock.schedule);
  throttle.submit("a");
  clock.flush();
  throttle.submit("b");
  throttle.submit("be");
  clock.flush();
  assert.deepEqual(emitted, ["a", "be"]);
  assert.equal(clock.scheduled(), 2);
});

test("throttle cancel drops the value waiting in the current interval", () => {
  const emitted: string[] = [];
  const clock = manualSchedule();
  const throttle = throttleLatest(200, (value: string) => emitted.push(value), clock.schedule);
  throttle.submit("a");
  throttle.cancel();
  clock.flush();
  throttle.submit("b");
  clock.flush();
  assert.deepEqual(emitted, ["b"]);
});
