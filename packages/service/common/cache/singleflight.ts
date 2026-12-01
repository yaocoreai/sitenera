import type { Cache } from "@platform/cache/contracts.ts";

const cacheKeyLanes = new WeakMap<Cache, Map<string, Promise<unknown>>>();

export function enqueueCacheKey<T>(cache: Cache, key: string, task: () => Promise<T>): Promise<T> {
  const lanes = cacheKeyLanes.get(cache) ?? new Map<string, Promise<unknown>>();
  if (!cacheKeyLanes.has(cache)) cacheKeyLanes.set(cache, lanes);
  const previous = lanes.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  const tracked = run.finally(() => {
    if (lanes.get(key) === tracked) lanes.delete(key);
  });
  void tracked.catch(() => undefined);
  lanes.set(key, tracked);
  return run;
}

export function singleflight<T>(
  flights: Map<string, Promise<T>>,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const existing = flights.get(key);
  if (existing) return existing;
  const pending = Promise.resolve()
    .then(load)
    .finally(() => {
      if (flights.get(key) === pending) flights.delete(key);
    });
  flights.set(key, pending);
  return pending;
}
