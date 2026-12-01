import { defineBackgroundDefinitionRegistry } from "../queue/service.ts"
import type {
  EventDefinition,
  EventSubscriberDefinition,
} from "./definition.ts";
import type { ReadonlyRegistry } from "../queue/service.ts";

export type EventRegistry = ReadonlyRegistry<EventDefinition>;
export type SubscriberRegistry = ReadonlyRegistry<EventSubscriberDefinition>;

export const defineEvents = (definitions: readonly EventDefinition[]) =>
  defineBackgroundDefinitionRegistry(definitions, "Event");
export const defineEventSubscribers = (
  definitions: readonly EventSubscriberDefinition[],
) => defineBackgroundDefinitionRegistry(definitions, "Subscriber");
