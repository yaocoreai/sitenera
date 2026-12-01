import { useMemo } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

const resolveLimit = 100;

const inflight = new Map<string, Promise<unknown>>();

type OpenResolveBatch = {
  client: QueryClient;
  scope: readonly unknown[];
  ids: string[];
  limit: number;
  load: (ids: readonly string[]) => Promise<readonly { [key: string]: unknown }[]>;
  idOf: (item: { [key: string]: unknown }) => string;
  promise: Promise<ReadonlyMap<string, unknown>>;
  resolve: (rows: ReadonlyMap<string, unknown>) => void;
  reject: (error: unknown) => void;
};

const openBatches = new Map<string, OpenResolveBatch>();

function batchKey(scope: readonly unknown[]) {
  return JSON.stringify(scope);
}

function openResolveBatch<Item>(client: QueryClient, input: ResolveCachedInput<Item>): OpenResolveBatch {
  const key = batchKey(input.scope);
  const current = openBatches.get(key);
  if (current) {
    current.limit = Math.min(current.limit, input.limit ?? resolveLimit);
    return current;
  }
  let resolve!: OpenResolveBatch["resolve"];
  let reject!: OpenResolveBatch["reject"];
  const promise = new Promise<ReadonlyMap<string, unknown>>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  const batch: OpenResolveBatch = {
    client,
    scope: input.scope,
    ids: [],
    limit: input.limit ?? resolveLimit,
    load: input.load as OpenResolveBatch["load"],
    idOf: input.idOf as OpenResolveBatch["idOf"],
    promise,
    resolve,
    reject,
  };
  openBatches.set(key, batch);
  queueMicrotask(() => {
    if (openBatches.get(key) === batch) openBatches.delete(key);
    void flushResolveBatch(batch);
  });
  return batch;
}

async function flushResolveBatch(batch: OpenResolveBatch) {
  const ids = batch.ids;
  try {
    const rows = (await Promise.all(chunkIds(ids, batch.limit).map((chunk) => batch.load(chunk)))).flat();
    const found = new Map(rows.map((row) => [batch.idOf(row), row]));
    const stored = new Map<string, unknown>();
    for (const id of ids) {
      const item = found.get(id) ?? null;
      stored.set(id, item);
      batch.client.setQueryData(resolveIdKey(batch.scope, id), item);
    }
    batch.resolve(stored);
  } catch (error) {
    batch.reject(error);
  } finally {
    for (const id of ids) inflight.delete(flightKey(batch.scope, id));
  }
}

export function chunkIds<T>(values: readonly T[], size: number) {
  const chunks: T[][] = [];
  const step = Math.max(1, size);
  for (let index = 0; index < values.length; index += step) chunks.push(values.slice(index, index + step));
  return chunks;
}

export function resolveCacheKey(scope: readonly unknown[]) {
  return ["resolve", ...scope] as const;
}

export function invalidateResolveCache(client: QueryClient, scope: readonly unknown[]) {
  return client.invalidateQueries({ queryKey: resolveCacheKey(scope) });
}

type ResolveCachedInput<Item> = {
  scope: readonly unknown[];
  ids: readonly string[];
  limit?: number;
  staleTime?: number;
  load: (ids: readonly string[]) => Promise<readonly Item[]>;
  idOf: (item: Item) => string;
};

function resolveIdKey(scope: readonly unknown[], id: string) {
  return [...resolveCacheKey(scope), "id", id] as const;
}

function keepResolvedIds(client: QueryClient, scope: readonly unknown[]) {
  client.setQueryDefaults([...resolveCacheKey(scope), "id"], { gcTime: Number.POSITIVE_INFINITY });
}

function flightKey(scope: readonly unknown[], id: string) {
  return JSON.stringify([scope, id]);
}

function cachedItem<Item>(client: QueryClient, scope: readonly unknown[], id: string, staleTime: number) {
  const state = client.getQueryState<Item | null>(resolveIdKey(scope, id));
  if (state?.status !== "success" || state.isInvalidated) return undefined;
  if (Number.isFinite(staleTime) && Date.now() - state.dataUpdatedAt >= staleTime) return undefined;
  return state.data ?? null;
}

export function readResolvedCache<Item>(client: QueryClient, input: Pick<ResolveCachedInput<Item>, "scope" | "ids" | "staleTime">) {
  const staleTime = input.staleTime ?? Number.POSITIVE_INFINITY;
  const ids = [...new Set(input.ids)];
  const rows: Item[] = [];
  let updatedAt = Number.POSITIVE_INFINITY;
  for (const id of ids) {
    const state = client.getQueryState<Item | null>(resolveIdKey(input.scope, id));
    const cached = cachedItem<Item>(client, input.scope, id, staleTime);
    if (cached === undefined || !state) return undefined;
    updatedAt = Math.min(updatedAt, state.dataUpdatedAt);
    if (cached) rows.push(cached);
  }
  return { rows, updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now() };
}

export async function resolveCached<Item>(client: QueryClient, input: ResolveCachedInput<Item>): Promise<Item[]> {
  keepResolvedIds(client, input.scope);
  const staleTime = input.staleTime ?? Number.POSITIVE_INFINITY;
  const ids = [...new Set(input.ids)];
  const results = new Map<string, Item | null>();
  const missing: string[] = [];
  const waits: Promise<void>[] = [];

  for (const id of ids) {
    const cached = cachedItem<Item>(client, input.scope, id, staleTime);
    if (cached !== undefined) {
      results.set(id, cached);
      continue;
    }
    const pending = inflight.get(flightKey(input.scope, id)) as Promise<Item | null> | undefined;
    if (pending) {
      waits.push(pending.then((item) => { results.set(id, item); }));
      continue;
    }
    missing.push(id);
  }

  if (missing.length) {
    const batch = openResolveBatch(client, input);
    for (const id of missing) {
      if (!batch.ids.includes(id)) batch.ids.push(id);
      const pending = batch.promise.then((rows) => (rows.get(id) ?? null) as Item | null);
      inflight.set(flightKey(input.scope, id), pending);
      waits.push(pending.then((item) => { results.set(id, item); }));
    }
  }

  await Promise.all(waits);
  return ids.flatMap((id) => {
    const item = results.get(id);
    return item ? [item] : [];
  });
}

export function useResolvedIds<Item>(input: ResolveCachedInput<Item> & { enabled?: boolean }) {
  const client = useQueryClient();
  const idsKey = input.ids.join("\n");
  const unique = useMemo(() => [...new Set(idsKey.split("\n").filter(Boolean))], [idsKey]);
  const enabled = (input.enabled ?? true) && unique.length > 0;
  const staleTime = input.staleTime ?? Number.POSITIVE_INFINITY;
  const cached = unique.length > 0
    ? readResolvedCache<Item>(client, { scope: input.scope, ids: unique, staleTime })
    : undefined;
  return useQuery({
    queryKey: [...resolveCacheKey(input.scope), "batch", unique],
    queryFn: () => resolveCached(client, {
      scope: input.scope,
      ids: unique,
      limit: input.limit,
      staleTime,
      load: input.load,
      idOf: input.idOf,
    }),
    enabled,
    staleTime,
    ...(cached ? { initialData: cached.rows, initialDataUpdatedAt: cached.updatedAt } : {}),
  });
}
