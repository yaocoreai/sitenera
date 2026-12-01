import { redisCacheEpoch } from "@platform/cache/redis.ts";
import { log } from "@platform/log/index.ts";
import type { ServiceHost } from "@platform/service/host.ts";
import { recoverPendingPageInvalidations } from "@service/features/cms/service.ts";
import { resolveServiceAppContext } from "./scope.ts";

type Recovery = { checked?: symbol; pending?: Promise<boolean> };
const recoveries = new WeakMap<ServiceHost["environment"], Recovery>();

export function prepareNodePublicationRecovery(host: ServiceHost, url: string) {
  let state = recoveries.get(host.environment);
  if (!state) {
    state = {};
    recoveries.set(host.environment, state);
  }
  const epoch = redisCacheEpoch(url);
  if (epoch && state.checked === epoch) return;
  return () => recover(host, url, state);
}

function recover(host: ServiceHost, url: string, state: Recovery): Promise<boolean> {
  const epoch = redisCacheEpoch(url);
  if (!epoch) return Promise.resolve(false);
  if (state.checked === epoch) return Promise.resolve(true);
  if (state.pending) return state.pending;
  state.pending = (async () => {
    try {
      const app = resolveServiceAppContext(host);
      const [database, cache] = await Promise.all([app.database(), app.cache()]);
      await recoverPendingPageInvalidations(database, cache);
      if (redisCacheEpoch(url) !== epoch) return false;
      state.checked = epoch;
      return true;
    } catch (error) {
      log.warn({ module: "cms", feature: "publication-recovery", error });
      return false;
    }
  })().finally(() => { state.pending = undefined; });
  return state.pending;
}
