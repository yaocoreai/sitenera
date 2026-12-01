import assert from "node:assert/strict";
import test from "node:test";
import { canvasPageListModules, joinInflight, shareModulePageList } from "@admin/features/cms/theme/canvas/page-list.ts";

test("one module on the canvas loads one page list", () => {
  const listed = new Set<string>();
  assert.deepEqual(canvasPageListModules(["pages", "pages", "news"], listed), ["pages", "news"]);
  listed.add("pages");
  assert.deepEqual(canvasPageListModules(["pages", "news", ""], listed), ["news"]);
});

test("an in-flight page list is shared and can run again after it finishes", async () => {
  const flights = new Map<string, Promise<string>>();
  let starts = 0;
  const start = () => {
    starts += 1;
    return Promise.resolve("pages");
  };
  const [first, second] = await Promise.all([
    joinInflight(flights, "pages", start),
    joinInflight(flights, "pages", start),
  ]);
  assert.equal(first, "pages");
  assert.equal(second, "pages");
  assert.equal(starts, 1);
  assert.equal(flights.size, 0);
  await joinInflight(flights, "pages", start);
  assert.equal(starts, 2);
});

test("the canvas and the page picker share one in-flight module list", async () => {
  let starts = 0;
  const start = () => {
    starts += 1;
    return Promise.resolve(["home"]);
  };
  const [canvas, picker] = await Promise.all([
    shareModulePageList("news", start),
    shareModulePageList("news", start),
  ]);
  assert.deepEqual(canvas, ["home"]);
  assert.deepEqual(picker, ["home"]);
  assert.equal(starts, 1);
  await shareModulePageList("news", start);
  assert.equal(starts, 2);
});

test("a failed page list does not block the next request", async () => {
  const flights = new Map<string, Promise<string>>();
  let starts = 0;
  await assert.rejects(joinInflight(flights, "pages", () => {
    starts += 1;
    return Promise.reject(new Error("offline"));
  }));
  assert.equal(flights.size, 0);
  await joinInflight(flights, "pages", () => {
    starts += 1;
    return Promise.resolve("pages");
  });
  assert.equal(starts, 2);
});
