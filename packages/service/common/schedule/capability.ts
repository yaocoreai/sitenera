import type { BaseAppContext } from "../app/context.ts";
import type { BackgroundHost } from "../queue/service.ts";
import type { Schedule } from "./contracts.ts";

export async function createSchedule(app: BaseAppContext): Promise<Schedule> {
  const { openBackgroundRuntime } = await import("../queue/service.ts");
  return (await openBackgroundRuntime(app as BackgroundHost)).schedule;
}
