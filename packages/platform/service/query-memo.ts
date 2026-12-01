import { AsyncLocalStorage } from "node:async_hooks";

export type QueryMemo = {
  deferPageSnapshotPublication?: boolean;
  deferPageAssetRefill?: boolean;
  documentCandidate?: Readonly<{ locale: string; generation: string }>;
  translationGenerations?: ReadonlyMap<string, string | null>;
  entryLists?: Map<string, Promise<readonly string[]>>;
  keywordPages: Map<string, Promise<readonly string[]>>;
  keywordOwners: Map<string, Promise<readonly string[] | undefined>>;
};

const queryMemoKey = Symbol.for("platform.service.queryMemoStorage");
const registry = globalThis as typeof globalThis & { [queryMemoKey]?: AsyncLocalStorage<QueryMemo> };
const queryMemoStorage = registry[queryMemoKey] ??= new AsyncLocalStorage<QueryMemo>();
const queryMemoSlot = Symbol.for("platform.service.queryMemo");

export function createQueryMemo(): QueryMemo {
  return { entryLists: new Map(), keywordPages: new Map(), keywordOwners: new Map() };
}

export function requestQueryMemo(locals: unknown): QueryMemo | undefined {
  if (!locals || typeof locals !== "object") return undefined;
  const record = locals as Record<symbol, QueryMemo | undefined>;
  return record[queryMemoSlot] ??= createQueryMemo();
}

export function readQueryMemo() {
  return queryMemoStorage.getStore();
}

export function withQueryMemo<T>(memo: QueryMemo, run: () => Promise<T>) {
  return queryMemoStorage.run(memo, run);
}
