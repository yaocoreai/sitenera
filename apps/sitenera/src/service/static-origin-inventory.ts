import type { R2Bucket } from "@platform/storage/r2-contracts.ts";

const key = "static-document/v1/origin-routes.json";
const maxBytes = 2 * 1024 * 1024;
const refreshMs = 20_000;
const negativeRouteTtlMs = 2_000;
const retryMs = 5_000;
type Inventory = Readonly<{ origins: readonly string[]; addresses: readonly string[] }>;
type VisitInventory = {
  origins: ReadonlySet<string>;
  addresses: ReadonlySet<string>;
  etag?: string;
  observedAt: number;
};
type Memo = { inventory?: VisitInventory; pending?: Promise<void>; retryAfter?: number; written?: { version: number; validUntil: number } };
const memos = new WeakMap<R2Bucket, Memo>();

function memoFor(bucket: R2Bucket) {
  const existing = memos.get(bucket);
  if (existing) return existing;
  const memo: Memo = {};
  memos.set(bucket, memo);
  return memo;
}

export async function publishStaticOriginInventory(bucket: R2Bucket, version: number, inventory: Inventory) {
  const memo = memoFor(bucket);
  if (memo.written && memo.written.version >= version && memo.written.validUntil > Date.now()) return;
  const encoder = new TextEncoder();
  let bytes = encoder.encode(JSON.stringify(inventory));
  if (bytes.byteLength > maxBytes) {
    inventory = { origins: [], addresses: [] };
    bytes = encoder.encode(JSON.stringify(inventory));
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const previous = bucket.head ? await bucket.head(key) : await bucket.get(key);
    if (previous && "body" in previous) await previous.body?.cancel();
    const storedVersion = Number(previous?.customMetadata?.inventoryVersion) || 0;
    if (storedVersion >= version) {
      memo.written = { version: storedVersion, validUntil: Date.now() + 300_000 };
      return;
    }
    if (previous && !previous.etag) throw new Error("Static origin inventory has no storage ETag");
    const onlyIf = previous ? new Headers({ "If-Match": '"' + previous.etag + '"' }) : new Headers({ "If-None-Match": "*" });
    const written = await bucket.put(key, bytes, { onlyIf, customMetadata: { inventoryVersion: String(version) } });
    if (!written) continue;
    memo.written = { version, validUntil: Date.now() + 300_000 };
    memo.inventory = toVisitInventory(inventory, written.etag);
    memo.pending = undefined;
    return;
  }
  throw new Error("Static origin inventory was repeatedly changed while publishing");
}

function toVisitInventory(inventory: Inventory, etag?: string): VisitInventory {
  return { origins: new Set(inventory.origins), addresses: new Set(inventory.addresses), etag, observedAt: Date.now() };
}

async function readInventory(bucket: R2Bucket, previous?: VisitInventory) {
  const object = await bucket.get(key, previous?.etag ? { onlyIf: { etagDoesNotMatch: previous.etag } } : undefined);
  if (object && !object.body && previous?.etag && object.etag === previous.etag) {
    return { ...previous, observedAt: Date.now() };
  }
  if (!object?.body) return;
  if (object.size === undefined || object.size > maxBytes) {
    await object.body.cancel();
    return;
  }
  const data: unknown = await new Response(object.body).json();
  if (!data || typeof data !== "object" || !("origins" in data) || !("addresses" in data)) return;
  const { origins, addresses } = data;
  if (!Array.isArray(origins) || !origins.every(value => typeof value === "string") ||
      !Array.isArray(addresses) || !addresses.every(value => typeof value === "string")) return;
  return toVisitInventory({ origins, addresses }, object.etag);
}

export function staticOriginMayHaveRelease(bucket: R2Bucket, url: URL, defer?: (promise: Promise<unknown>) => void) {
  const memo = memoFor(bucket);
  const inventory = memo.inventory;
  if (inventory?.addresses.has(url.href)) return true;
  const now = Date.now();
  if (inventory) {
    const knownOrigin = inventory.origins.has(url.origin);
    const ttl = knownOrigin ? negativeRouteTtlMs : refreshMs;
    if (now - inventory.observedAt < ttl) return !knownOrigin;
  }
  if (!memo.pending && now >= (memo.retryAfter ?? 0)) {
    const pending = readInventory(bucket, inventory).then(result => {
      if (memo.pending !== pending) return;
      memo.inventory = result;
      memo.retryAfter = result ? undefined : Date.now() + retryMs;
    }, () => {
      if (memo.pending === pending) memo.retryAfter = Date.now() + retryMs;
    }).finally(() => {
      if (memo.pending === pending) memo.pending = undefined;
    });
    memo.pending = pending;
    defer?.(pending);
  }
  return true;
}
