import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import type { ServiceDeployment } from "@platform/runtime/deployment.ts";
import type { Coordination } from "@platform/coordination/contracts.ts";

export async function openCoordination(
  deployment: ServiceDeployment,
  environment: Readonly<Record<string, unknown>>,
): Promise<Coordination> {
  if (isRemoteProxyEnabled(environment)) {
    const { openRemoteCoordination } = await import("./remote.ts");
    return openRemoteCoordination(environment);
  }
  if (deployment === "workers") {
    const { openCoordination: openWorkersCoordination } = await import("./workers.ts");
    return openWorkersCoordination(environment);
  }
  if (deployment === "container") {
    const { openCoordination: openContainerCoordination } = await import("./container.ts");
    return openContainerCoordination(environment);
  }
  const { openCoordination: openStandaloneCoordination } = await import("./standalone.ts");
  return openStandaloneCoordination(environment);
}
