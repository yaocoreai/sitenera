import type { BaseAppContext } from "../app/context.ts";
import { readGeoDbPath } from "@platform/environment/read.ts";
import { privateAddress } from "@platform/http/upstream.ts";
import { createGeoService, type GeoService } from "./service.ts";

export async function createGeo(app: Pick<BaseAppContext, "platform">): Promise<GeoService> {
  const { deployment, environment } = app.platform;
  if (deployment === "workers") return createGeoService();
  const hasOverride = (["country", "city", "asn"] as const).some(dataset => readGeoDbPath(environment, dataset) !== undefined);
  return createGeoService({
    geo: async () => {
      const { openGeo } = await import("@platform/geo/index.ts");
      return openGeo(deployment, environment);
    },
    shouldLookupIp: hasOverride ? undefined : ip => !privateAddress(ip),
  });
}
