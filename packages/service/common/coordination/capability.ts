import type { BaseAppContext } from "../app/context.ts";
import type { Coordination } from "@platform/coordination/contracts.ts";

export async function createCoordination(
  app: Pick<BaseAppContext, "platform">,
): Promise<Coordination> {
  const { openCoordination } = await import("@platform/coordination/index.ts");
  return openCoordination(app.platform.deployment, app.platform.environment);
}
