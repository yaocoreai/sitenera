import { createNoopGeo, type Geo } from "@platform/geo/geo.ts";

export async function openGeo(
  _environment: Readonly<Record<string, unknown>>,
): Promise<Geo> {
  return createNoopGeo();
}
