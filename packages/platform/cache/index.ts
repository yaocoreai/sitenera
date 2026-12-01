import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import type { ServiceDeployment } from "@platform/runtime/deployment.ts";
import type { Cache } from "@platform/cache/contracts.ts";

export async function openCache(
  deployment: ServiceDeployment,
  environment: Readonly<Record<string, unknown>>,
): Promise<Cache> {
  if (isRemoteProxyEnabled(environment)) {
    const { openRemoteCache } = await import("./remote.ts");
    return openRemoteCache(environment);
  }
  if (deployment === "workers") {
    const { openCache: openWorkersCache } = await import("./workers.ts");
    return openWorkersCache(environment);
  }
  if (deployment === "container") {
    const { openCache: openContainerCache } = await import("./container.ts");
    return openContainerCache(environment);
  }
  const { openCache: openStandaloneCache } = await import("./standalone.ts");
  return openStandaloneCache(environment);
}
