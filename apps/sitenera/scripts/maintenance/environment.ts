import { buildSuitePlan, loadTargetEnvFile } from "../dev/suite.ts";
import { endpointParts, type MaintenanceEndpoint, type MaintenanceTarget } from "./plan.ts";

export {
  cloudflareProxyOptions,
  hasD1Databases,
  hasR2Buckets,
  openCloudflareProxy,
  readCloudflareConfig,
  withCloudflareApiToken,
} from "./cloudflare.ts";

export async function loadTargetEnv(root: string, target: MaintenanceTarget) {
  try {
    return await loadTargetEnvFile(root, target);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      throw new Error(`Environment file is missing: .env.${target}`);
    }
    throw error;
  }
}

export function maintenanceEnvironment(
  endpoint: MaintenanceEndpoint,
  fileEnv: Readonly<Record<string, string>>,
): Record<string, string> {
  const { place, target } = endpointParts(endpoint);
  if (place === "local") return buildSuitePlan({ mode: "dev", target, fileEnv }).env;
  if (place === "remote") return buildSuitePlan({ mode: "ops", target, fileEnv }).env;
  return { ...fileEnv, SERVICE_REMOTE_PROXY: "false" };
}

export function usesCloudflareProxy(endpoint: MaintenanceEndpoint) {
  const { place, target } = endpointParts(endpoint);
  return target === "cloudflare" && place !== "remote";
}
