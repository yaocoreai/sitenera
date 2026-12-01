import assert from "node:assert/strict";
import test from "node:test";
import { rememberRequest, requestMemoKey } from "../../../packages/platform/theme/request-memo.ts";

test("one render shares an in-flight query", async () => {
  const locals = {};
  let calls = 0;
  const load = () => {
    calls += 1;
    return Promise.resolve({ items: ["a"] });
  };
  const [first, second] = await Promise.all([
    rememberRequest(locals, requestMemoKey({ moduleId: "product", page: 1 }), load),
    rememberRequest(locals, requestMemoKey({ page: 1, moduleId: "product" }), load),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(first, { items: ["a"] });
  assert.deepEqual(second, { items: ["a"] });
});

test("a failed query is not reused", async () => {
  const locals = {};
  let calls = 0;
  const load = () => {
    calls += 1;
    return Promise.reject(new Error("unavailable"));
  };
  await assert.rejects(() => rememberRequest(locals, "entry", load), /unavailable/);
  await assert.rejects(() => rememberRequest(locals, "entry", load), /unavailable/);
  assert.equal(calls, 2);
});

test("another request does not see the previous result", async () => {
  let calls = 0;
  const load = () => {
    calls += 1;
    return Promise.resolve(calls);
  };
  assert.equal(await rememberRequest({}, "entry", load), 1);
  assert.equal(await rememberRequest({}, "entry", load), 2);
});

test("missing request state does not keep a result", async () => {
  let calls = 0;
  const load = () => {
    calls += 1;
    return Promise.resolve("ok");
  };
  assert.equal(await rememberRequest(undefined, "entry", load), "ok");
  assert.equal(await rememberRequest(undefined, "entry", load), "ok");
  assert.equal(calls, 2);
});
