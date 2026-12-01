import type { BaseAppContext } from "../app/context.ts";
import type { Queue } from "./model/contracts.ts";
import type { BackgroundHost } from "./open.ts";

export async function createQueue(app: BaseAppContext): Promise<Queue> {
  const { openBackgroundRuntime } = await import("./open.ts");
  return (await openBackgroundRuntime(app as BackgroundHost)).queue;
}
