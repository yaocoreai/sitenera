import type { ServiceDeployment } from "@platform/runtime/deployment.ts";
import type { Geo } from "@platform/geo/geo.ts";

export async function openGeo(
  deployment: ServiceDeployment,
  environment: Readonly<Record<string, unknown>>,
): Promise<Geo> {
  if (deployment === "workers") {
    const { openGeo: openWorkersGeo } = await import("./workers.ts");
    return openWorkersGeo(environment);
  }
  if (deployment === "container") {
    const { openGeo: openContainerGeo } = await import("./container.ts");
    return openContainerGeo(environment);
  }
  const { openGeo: openStandaloneGeo } = await import("./standalone.ts");
  return openStandaloneGeo(environment);
}
