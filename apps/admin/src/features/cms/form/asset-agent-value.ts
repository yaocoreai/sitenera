import { z } from "zod";

export function cmsAssetAgentValue(props: Record<string, unknown> | undefined) {
  return props?.multiple === true
    ? z.array(z.never()).max(0).describe("Set to [] to clear all selections. Use the asset picker to select assets.")
    : z.null().describe("Set to null to clear the selection. Use the asset picker to select an asset.");
}
