import type { Database } from "@platform/capability/contracts.ts";
import type { QueueRuntime } from "@platform/queue/transport.ts";

export interface BackgroundPersistenceDependencies {
  getDatabase(): Database | Promise<Database>;
  getQueueTransport(): QueueRuntime;
  dispatchQueueKeys?: readonly string[];
}
