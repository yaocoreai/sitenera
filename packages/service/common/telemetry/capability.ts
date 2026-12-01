import type { BaseAppContext } from "../app/context.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";

export async function createTelemetry(app: Pick<BaseAppContext, "platform">): Promise<TelemetryEngine> {
  const { openTelemetry } = await import("@platform/telemetry/index.ts");
  return openTelemetry(app.platform.deployment, app.platform.environment);
}
