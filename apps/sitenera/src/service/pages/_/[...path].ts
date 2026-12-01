import type { APIRoute } from "astro";
import { handleServiceRequest } from "@sitenera/service/gateway.ts";
import { readServiceHost } from "@platform/service/host.ts";
import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import { readNodeStorageDriver } from "@platform/environment/read.ts";
import { localR2UploadPath } from "@platform/storage/r2-local.ts";
import { stampConnectionIp } from "@platform/geo/connection.ts";

export const ALL: APIRoute = async (context) => {
  stampConnectionIp(context.request, readClientAddress(context));
  let host = readServiceHost(context.locals);
  if (host.deployment === "workers" && import.meta.env.DEV && host.environment.STORAGE) {
    const { localR2Environment, receiveLocalR2Upload } = await import("@platform/storage/r2-local.ts");
    host = { ...host, environment: localR2Environment(host.environment, context.url.origin) };
    if (context.url.pathname === localR2UploadPath) return receiveLocalR2Upload(context.request, host.environment);
  }
  if (context.url.pathname === localR2UploadPath &&
    host.deployment !== "workers" && !isRemoteProxyEnabled(host.environment) &&
    readNodeStorageDriver(host.environment) === "filesystem") {
    const { receiveFilesystemUpload } = await import("@platform/storage/filesystem-upload.ts");
    return receiveFilesystemUpload(context.request, host.environment);
  }
  return handleServiceRequest(context.request, host);
};

function readClientAddress(context: { clientAddress?: string }) {
  try {
    return context.clientAddress;
  } catch {
    return undefined;
  }
}
