import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import type { ServiceDeployment } from "@platform/runtime/deployment.ts";
import type { OpenedDatabases } from "./named.ts";

export type { OpenedDatabases };

export async function openDatabase(
  deployment: ServiceDeployment,
  environment: Readonly<Record<string, unknown>>,
): Promise<OpenedDatabases> {
  if (isRemoteProxyEnabled(environment)) {
    const { openRemoteDatabase } = await import("./remote.ts");
    return openRemoteDatabase(environment);
  }
  if (deployment === "workers") {
    const { openDatabase: openWorkersDatabase } = await import("./workers.ts");
    return openWorkersDatabase(environment);
  }
  if (deployment === "container") {
    const { openDatabase: openContainerDatabase } = await import("./container.ts");
    return openContainerDatabase(environment);
  }
  const { openDatabase: openStandaloneDatabase } = await import("./standalone.ts");
  return openStandaloneDatabase(environment);
}
