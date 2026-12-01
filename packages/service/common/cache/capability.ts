import type { BaseAppContext } from "../app/context.ts";
import type { Cache } from "@platform/cache/contracts.ts";

export async function createCache(app: Pick<BaseAppContext, "platform">): Promise<Cache> {
  const { openCache } = await import("@platform/cache/index.ts");
  return openCache(app.platform.deployment, app.platform.environment);
}
