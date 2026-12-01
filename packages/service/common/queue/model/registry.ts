import type { QueueDefinition } from "./definition.ts";
import { defineBackgroundDefinitionRegistry } from '../definition-registry.ts'
import type { ReadonlyRegistry } from '../registry.ts';

export type QueueRegistry = ReadonlyRegistry<QueueDefinition>;

export function defineQueues(definitions: readonly QueueDefinition[]): QueueRegistry {
  return defineBackgroundDefinitionRegistry(definitions, "Queue");
}
