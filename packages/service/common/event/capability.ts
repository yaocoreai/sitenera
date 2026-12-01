import type { BaseAppContext } from "../app/context.ts";
import type { BackgroundHost } from "../queue/service.ts";
import type { Event } from "./contracts.ts";

export async function createEvent(app: BaseAppContext): Promise<Event> {
  const { openBackgroundRuntime } = await import("../queue/service.ts");
  return (await openBackgroundRuntime(app as BackgroundHost)).event;
}
