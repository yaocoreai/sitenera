import type { APIRoute } from "astro";
import { copyConnectionIp, stampConnectionIp } from "@platform/geo/connection.ts";
import { readServiceHost } from "@platform/service/host.ts";
import { handleServiceRequest } from "@sitenera/service/gateway.ts";
import { storageSiteContentRequest } from "@sitenera/service/storage-site.ts";

export const ALL: APIRoute = async (context) => {
  stampConnectionIp(context.request, readClientAddress(context));
  let host = readServiceHost(context.locals);
  if (import.meta.env.DEV && host.deployment === "workers" && host.environment.STORAGE) {
    const { localR2Environment } = await import("@platform/storage/r2-local.ts");
    host = { ...host, environment: localR2Environment(host.environment, context.url.origin) };
  }
  const target = storageSiteContentRequest(context.url);
  if (!target) return new Response(null, { status: 404 });
  return handleServiceRequest(copyConnectionIp(context.request, new Request(target, context.request)), host);
};

function readClientAddress(context: { clientAddress?: string }) {
  try {
    return context.clientAddress;
  } catch {
    return undefined;
  }
}
