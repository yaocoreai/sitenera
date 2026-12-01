import assert from "node:assert/strict";
import test from "node:test";
import { batchWorkersCachePurge } from "@sitenera/service/workers-cache-purge.ts";
import { CoordinationDurableObject, coordinateWorkersCachePurge } from "@sitenera/service/workers-purge-coordination.ts";

function coordinationStorage() {
  const records = new Map<string, unknown>();
  return {
    async get<T>(key: string) { return structuredClone(records.get(key)) as T | undefined; },
    async put<T>(key: string, value: T) { records.set(key, structuredClone(value)); },
    async deleteAll() { records.clear(); },
    async setAlarm() {},
  };
}

function pageTag(index: number) {
  return "sitenera-document-" + index.toString(16).padStart(64, "0");
}

test("a queue batch deduplicates ready tags and respects the Workers Cache purge limit", async () => {
  const calls: string[][] = [];
  const purge = batchWorkersCachePurge(async ({ tags }) => {
    calls.push(tags);
    return { success: true };
  });
  const tags = Array.from({ length: 101 }, (_, index) => `page-${index}`);
  const results = await Promise.all([...tags, tags[0]!].map(tag => purge({ tags: [tag] })));
  assert.deepEqual(calls, [tags.slice(0, 100), tags.slice(100)]);
  assert.equal(results.length, 102);
  assert.ok(results.every(result => result && typeof result === "object" && "success" in result && result.success === true));
});

test("a later publication of the same tag waits for a fresh purge, including after a failed call", async () => {
  const started = Promise.withResolvers<void>();
  const first = Promise.withResolvers<unknown>();
  const calls: string[][] = [];
  const purge = batchWorkersCachePurge(async ({ tags }) => {
    calls.push(tags);
    if (calls.length === 1) {
      started.resolve();
      return first.promise;
    }
    return { success: true };
  });
  const old = purge({ tags: ["shared"] });
  const companion = purge({ tags: ["companion"] });
  const failed = Promise.allSettled([old, companion]);
  await started.promise;
  const newer = purge({ tags: ["shared"] });
  const error = new Error("purge failed");
  first.reject(error);
  assert.deepEqual(await failed, [
    { status: "rejected", reason: error }, { status: "rejected", reason: error },
  ]);
  assert.deepEqual(await newer, { success: true });
  assert.deepEqual(calls, [["shared", "companion"], ["shared"]]);
});

test("independent queue invocations share a purge and each receives its failure receipt", async () => {
  const coordinator = new CoordinationDurableObject({ storage: coordinationStorage() });
  const environment = {
    CLOUDFLARE_STATIC_WORKERS_CACHE_COORDINATED_PURGE: "true",
    COORDINATION: { idFromName: (name: string) => name, get: () => coordinator },
  };
  const started = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<{ success: boolean }>();
  const calls: string[][] = [];
  const native = async ({ tags }: { tags: string[] }) => {
    calls.push(tags);
    started.resolve();
    return calls.length === 1 ? receipt.promise : { success: true };
  };
  const first = coordinateWorkersCachePurge(environment, native)!;
  const second = coordinateWorkersCachePurge(environment, native)!;
  const acknowledgements: unknown[] = [];
  const batch = Promise.all([
    first({ tags: [pageTag(1)] }),
    second({ tags: [pageTag(1), pageTag(2)] }),
  ])
    .then(result => acknowledgements.push(...result));
  await started.promise;
  assert.deepEqual(calls, [[pageTag(1), pageTag(2)]]);
  assert.deepEqual(acknowledgements, []);
  receipt.resolve({ success: false });
  await batch;
  assert.deepEqual(acknowledgements, [{ success: false }, { success: false }]);
  assert.deepEqual(await second({ tags: [pageTag(2)] }), { success: true });
  assert.deepEqual(calls, [[pageTag(1), pageTag(2)], [pageTag(2)]]);
});

test("purge capacity survives coordinator restart and replenishes at the configured rate", async t => {
  const state = { storage: coordinationStorage() };
  let coordinator = new CoordinationDurableObject(state);
  let now = 100_000;
  t.mock.method(Date, "now", () => now);
  const send = (operation: string, id: string, payload = {}) => coordinator.fetch(
    new Request("https://coordination.internal/workers-cache-purge/" + operation, {
      method: "POST", body: JSON.stringify({ id, ...payload }),
    }),
  );
  for (let index = 0; index < 25; index++) {
    const id = crypto.randomUUID();
    assert.equal((await send("submit", id, { tags: [pageTag(index)] })).status, 200);
    now += 100;
    const response = await send("take", id);
    const { token, tags } = await response.json() as { token: string; tags: string[] };
    assert.ok(token);
    assert.deepEqual(tags, [pageTag(index)]);
    assert.equal((await send("finish", id, { token, success: true })).status, 200);
  }
  coordinator = new CoordinationDurableObject(state);
  const id = crypto.randomUUID();
  assert.equal((await send("submit", id, { tags: [pageTag(25)] })).status, 200);
  now += 100;
  assert.deepEqual(await (await send("take", id)).json(), { waitMs: 9500 });
  now += 9500;
  const { token, tags } = await (await send("take", id)).json() as { token: string; tags: string[] };
  assert.ok(token);
  assert.deepEqual(tags, [pageTag(25)]);
});
