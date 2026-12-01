import {
  readHostServiceRole,
  readOptionalEnvironmentFlag,
} from "@platform/environment/read.ts";
import type {
  ServiceDeployment,
  ServiceMode,
} from "@service/common/app/context.ts";

const processLoopOwnerKey = Symbol.for("sitenera.node-background-loop-owner");
const localLoopOwner = Symbol();
const processLoopOwner = globalThis as typeof globalThis & { [processLoopOwnerKey]?: symbol };

export function claimNodeBackgroundLoop() {
  processLoopOwner[processLoopOwnerKey] = localLoopOwner;
}

export function shouldStartBackgroundLoop(
  platform: Readonly<{
    deployment: ServiceDeployment;
    mode: ServiceMode;
    environment: Readonly<Record<string, unknown>>;
  }>,
): boolean {
  if (readOptionalEnvironmentFlag(platform.environment, "SERVICE_REMOTE_PROXY")) {
    return false;
  }
  if (platform.deployment === "workers") return false;
  const owner = processLoopOwner[processLoopOwnerKey];
  if (owner !== undefined && owner !== localLoopOwner) return false;
  const role = readHostServiceRole(platform.environment);
  const explicit = readOptionalEnvironmentFlag(platform.environment, "QUEUE_CONSUMER_ENABLED");
  if (role === "web") return false;
  if (explicit !== undefined) return explicit;
  return platform.mode !== "test";
}
