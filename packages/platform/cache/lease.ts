import type { Cache } from "./contracts.ts";

const leasePollMs = 50;
const leaseNotificationFallbackMs = 250;

export async function waitForCacheLeaseRelease(cache: Cache, key: string, deadline: number, until?: Promise<void>) {
  let signaled = false;
  let stopped = false;
  let wake: (() => void) | undefined;
  const watcher = cache.watchLeaseRelease?.(key, () => {
    signaled = true;
    wake?.();
  });
  void until?.then(() => {
    stopped = true;
    wake?.();
  });
  try {
    let interval = leasePollMs;
    let remaining = deadline - performance.now();
    while (!stopped && remaining > 0) {
      if (!signaled) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(recheck, Math.min(interval, remaining));
          wake = recheck;
          function recheck() {
            clearTimeout(timer);
            wake = undefined;
            resolve();
          }
        });
      }
      if (stopped) return;
      signaled = false;
      if (!await cache.get(key)) return;
      remaining = deadline - performance.now();
      interval = watcher?.ready() ? leaseNotificationFallbackMs : leasePollMs;
    }
  } finally {
    watcher?.close();
  }
}
