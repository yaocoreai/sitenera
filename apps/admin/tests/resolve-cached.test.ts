import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

import { invalidateResolveCache, readResolvedCache, resolveCached } from "@admin/common/query/resolve-cached.ts";

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

test("resolve cache batches ids and skips ones already stored", async () => {
  const requests: string[][] = [];
  const cache = client();
  const load = async (ids: readonly string[]) => {
    requests.push([...ids]);
    return ids.filter((id) => id !== "missing").map((id) => ({ id }));
  };
  const first = await resolveCached(cache, {
    scope: ["batch"],
    ids: ["b", "a", "b", "missing"],
    limit: 2,
    load,
    idOf: (item) => item.id,
  });
  assert.deepEqual(first.map((item) => item.id), ["b", "a"]);
  assert.deepEqual(requests, [["b", "a"], ["missing"]]);
  requests.length = 0;
  const second = await resolveCached(cache, {
    scope: ["batch"],
    ids: ["a", "c", "missing"],
    limit: 2,
    load,
    idOf: (item) => item.id,
  });
  assert.deepEqual(second.map((item) => item.id), ["a", "c"]);
  assert.deepEqual(requests, [["c"]]);
  assert.equal(cache.getQueryCache().find({ queryKey: ["resolve", "batch", "id", "a"] })?.gcTime, Number.POSITIVE_INFINITY);
  assert.equal(cache.getQueryCache().find({ queryKey: ["resolve", "batch", "id", "missing"] })?.gcTime, Number.POSITIVE_INFINITY);
});

test("resolved rows can be read without another request until the cache is cleared", async () => {
  const cache = client();
  let calls = 0;
  const load = async (ids: readonly string[]) => {
    calls += 1;
    return ids.filter((id) => id !== "missing").map((id) => ({ id }));
  };
  await resolveCached(cache, { scope: ["peek"], ids: ["a", "missing"], load, idOf: (item) => item.id });
  assert.deepEqual(readResolvedCache(cache, { scope: ["peek"], ids: ["missing", "a"] })?.rows.map((item) => item.id), ["a"]);
  assert.equal(readResolvedCache(cache, { scope: ["peek"], ids: ["a", "b"] }), undefined);
  await invalidateResolveCache(cache, ["peek"]);
  assert.equal(readResolvedCache(cache, { scope: ["peek"], ids: ["a"] }), undefined);
  assert.equal(calls, 1);
});

test("a mounted resolve query does not load ids already in memory", async () => {
  const cache = client();
  const requests: string[][] = [];
  const load = async (ids: readonly string[]) => {
    requests.push([...ids]);
    return ids.map((id) => ({ id }));
  };
  await resolveCached(cache, { scope: ["shown"], ids: ["a"], load, idOf: (item) => item.id });
  requests.length = 0;
  const cached = readResolvedCache(cache, { scope: ["shown"], ids: ["a"] });
  assert.ok(cached);
  let fetches = 0;
  const observer = new QueryObserver(cache, {
    queryKey: ["resolve", "shown", "batch", ["a"]],
    queryFn: () => {
      fetches += 1;
      return resolveCached(cache, { scope: ["shown"], ids: ["a"], load, idOf: (item: { id: string }) => item.id });
    },
    staleTime: Number.POSITIVE_INFINITY,
    initialData: cached.rows,
    initialDataUpdatedAt: cached.updatedAt,
  });
  const unsubscribe = observer.subscribe(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fetches, 0);
  assert.deepEqual(requests, []);
  assert.deepEqual(observer.getCurrentResult().data, [{ id: "a" }]);
  unsubscribe();
});

test("resolve cache loads chunks together", async () => {
  const cache = client();
  let active = 0;
  let peak = 0;
  const load = async (ids: readonly string[]) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 30));
    active -= 1;
    return ids.map((id) => ({ id }));
  };
  const rows = await resolveCached(cache, {
    scope: ["parallel"],
    ids: ["a", "b", "c"],
    limit: 2,
    load,
    idOf: (item) => item.id,
  });
  assert.deepEqual(rows.map((item) => item.id), ["a", "b", "c"]);
  assert.equal(peak, 2);
});

test("resolve cache joins ids requested in the same turn", async () => {
  const requests: string[][] = [];
  const cache = client();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const load = async (ids: readonly string[]) => {
    requests.push([...ids]);
    await gate;
    return ids.map((id) => ({ id }));
  };
  const input = { scope: ["flight"], limit: 100, load, idOf: (item: { id: string }) => item.id };
  const first = resolveCached(cache, { ...input, ids: ["a", "b"] });
  const second = resolveCached(cache, { ...input, ids: ["b", "c"] });
  release();
  const [left, right] = await Promise.all([first, second]);
  assert.deepEqual(left.map((item) => item.id), ["a", "b"]);
  assert.deepEqual(right.map((item) => item.id), ["b", "c"]);
  assert.deepEqual(requests, [["a", "b", "c"]]);
});

test("resolve cache retries an id after the request fails or the cache is cleared", async () => {
  let fail = true;
  const requests: string[][] = [];
  const cache = client();
  const load = async (ids: readonly string[]) => {
    requests.push([...ids]);
    if (fail) throw new Error("unavailable");
    return ids.map((id) => ({ id }));
  };
  const input = { scope: ["retry"], ids: ["a"], load, idOf: (item: { id: string }) => item.id };
  await assert.rejects(() => resolveCached(cache, input), /unavailable/);
  fail = false;
  assert.deepEqual((await resolveCached(cache, input)).map((item) => item.id), ["a"]);
  requests.length = 0;
  await resolveCached(cache, input);
  assert.deepEqual(requests, []);
  await invalidateResolveCache(cache, ["retry"]);
  assert.deepEqual((await resolveCached(cache, input)).map((item) => item.id), ["a"]);
  assert.deepEqual(requests, [["a"]]);
});
