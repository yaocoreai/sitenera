import { buildSuitePlan } from "../dev/suite.ts";
import { maintenanceEnvironment } from "../maintenance/environment.ts";
import { endpointParts, type MaintenanceEndpoint } from "../maintenance/plan.ts";

export function warmEndpointEnvironment(
  endpoint: MaintenanceEndpoint,
  fileEnv: Readonly<Record<string, string>>,
  processEnv: Readonly<Record<string, string | undefined>> = {},
): Record<string, string> {
  const { place, target } = endpointParts(endpoint);
  if (place !== "local") return maintenanceEnvironment(endpoint, fileEnv);
  return buildSuitePlan({ mode: "dev", target, fileEnv, processEnv }).env;
}
