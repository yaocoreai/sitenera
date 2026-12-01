import { readNodeStorageDriver } from "@platform/environment/read.ts";
import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import type { ServiceDeployment } from "@platform/runtime/deployment.ts";
import type { ObjectStorage } from "@platform/storage/contracts.ts";

export async function openObjectStorage(
  deployment: ServiceDeployment,
  environment: Readonly<Record<string, unknown>>,
): Promise<ObjectStorage> {
  if (isRemoteProxyEnabled(environment)) {
    const { openRemoteObjectStorage } = await import("./remote.ts");
    return openRemoteObjectStorage(environment);
  }
  const injected = environment.__OBJECT_STORAGE__;
  if (injected && typeof injected === "object") {
    return injected as ObjectStorage;
  }
  if (deployment === "workers") {
    const { openR2Storage } = await import("./r2.ts");
    return openR2Storage(environment);
  }
  if (readNodeStorageDriver(environment) === "filesystem") {
    const { openFilesystemStorage } = await import("./filesystem.ts");
    return openFilesystemStorage(environment);
  }
  const { openS3Storage } = await import("./s3.ts");
  return openS3Storage(environment, deployment);
}
