import { Buffer } from "node:buffer";
import { openCache } from "@platform/cache/index.ts";
import { waitForCacheLeaseRelease } from "@platform/cache/lease.ts";
import type { ServiceHost } from "@platform/service/host.ts";

const pending = new Map<string, Promise<void>>();
const maximumPendingRenders = 128;
const maximumRenderWaitMs = 5_000;

export async function claimSharedDocumentRender(service: ServiceHost, key: string, until: Promise<void>) {
  const pending = acquireSharedDocumentRender(service, key, until);
  const lease = await Promise.race([pending, until.then(() => undefined)]);
  if (!lease) void pending.then(result => result?.release?.()).catch(() => undefined);
  return lease;
}

async function acquireSharedDocumentRender(service: ServiceHost, key: string, until: Promise<void>) {
  try {
    const cache = await openCache(service.deployment, service.environment);
    if (!cache.acquireLease) return;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    const leaseKey = "document-render:" + Buffer.from(digest).toString("hex");
    const deadline = performance.now() + maximumRenderWaitMs;
    const release = await cache.acquireLease(leaseKey, maximumRenderWaitMs);
    if (release === undefined) return;
    if (release) return { release };

    await waitForCacheLeaseRelease(cache, leaseKey, deadline, until);
    return { release: undefined };
  } catch {
    return undefined;
  }
}

export function claimDocumentRender(key: string) {
  const current = pending.get(key);
  if (current) return { wait: current };
  if (pending.size >= maximumPendingRenders) return;

  const { promise, resolve } = Promise.withResolvers<void>();
  pending.set(key, promise);
  const timeout = setTimeout(finish, maximumRenderWaitMs);
  timeout.unref?.();
  return { finish, done: promise };

  function finish() {
    if (pending.get(key) !== promise) return;
    pending.delete(key);
    clearTimeout(timeout);
    resolve();
  }
}
