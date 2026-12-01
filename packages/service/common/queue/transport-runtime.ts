import type { BaseAppContext } from "../app/context.ts";
import type { QueueRuntime } from "@platform/queue/transport.ts";
import { isNodeProcessStopping, retainProcessDatabase } from "@platform/database/process-lifetime.ts";
import { registeredBackgroundCatalog } from "./registration.ts";

const transports = new WeakMap<object, Promise<QueueRuntime>>();

export function openBackgroundTransport({ platform }: Pick<BaseAppContext, "platform">): Promise<QueueRuntime> {
  const node = platform.deployment !== "workers";
  if (node && isNodeProcessStopping()) return Promise.reject(new Error("Queue runtime is closed"));
  const pending = transports.get(platform);
  if (pending) return pending;
  const { queues } = registeredBackgroundCatalog();
  const opening = open();
  transports.set(platform, opening);
  void opening.catch(() => {
    if (transports.get(platform) === opening) transports.delete(platform);
  });
  return opening;

  async function open() {
    const { openQueue } = await import("@platform/queue/index.ts");
    const transport = await openQueue(platform.deployment, platform.environment, [...queues.values()]);
    const lifecycle = {
      async close() {
        try {
          await transport.close?.();
        } finally {
          if (transports.get(platform) === opening) transports.delete(platform);
        }
      },
    };
    if (node) retainProcessDatabase(lifecycle, { beforeDatabases: true });
    return { ...transport, close: () => lifecycle.close() };
  }
}
