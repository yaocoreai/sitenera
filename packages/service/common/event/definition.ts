import {
  assertBackgroundDefinitionKey,
  assertBackgroundDefinitionRevision,
} from "../queue/service.ts";
import {
  assertBackgroundReplaySafety,
  InvalidBackgroundPayloadError,
  validateCompatibleBackgroundPayloads,
  type CompatibleBackgroundPayloads,
  type BackgroundReplaySafety,
} from "../queue/service.ts";
import { SchemaParseError, type Schema } from "@platform/schema/index.ts";

export type EventDelivery = "persistent" | "direct";

export type EventDefinition<TPayload = unknown> = Readonly<{
  key: string;
  version: number;
  delivery: EventDelivery;
  maxSubscriberAttempts?: number;
  payload: Schema<unknown, TPayload>;
  compatiblePayloads?: CompatibleBackgroundPayloads<TPayload>;
}>;

export type EventDefinitionInput<TPayload = unknown> = Omit<
  EventDefinition<TPayload>,
  "delivery"
> &
  Readonly<{ delivery?: EventDelivery }>;

export type EventSubscriberDefinition<TPayload = unknown> = Readonly<{
  key: string;
  revision?: number;
  event: EventDefinition<TPayload>;
  maxAttempts: number;
  replaySafety: BackgroundReplaySafety;
  queueKey?: string;
}>;

export function defineEvent<TPayload>(
  definition: EventDefinitionInput<TPayload>,
): EventDefinition<TPayload> {
  assertBackgroundDefinitionKey(definition.key);
  if (!Number.isSafeInteger(definition.version) || definition.version < 1)
    throw new Error(`Invalid Event version for ${definition.key}`);
  const delivery = definition.delivery ?? "persistent";
  if (delivery !== "persistent" && delivery !== "direct")
    throw new Error(`Invalid Event delivery for ${definition.key}`);
  if (definition.maxSubscriberAttempts !== undefined && (!Number.isSafeInteger(definition.maxSubscriberAttempts) || definition.maxSubscriberAttempts < 1 || definition.maxSubscriberAttempts > 100)) throw new Error(`Invalid Event subscriber max attempts for ${definition.key}`);
  if (!definition.payload || typeof definition.payload.safeParse !== "function")
    throw new Error(`Event payload Schema is required for ${definition.key}`);
  const compatiblePayloads = validateCompatibleBackgroundPayloads(
    definition.key, definition.version, definition.compatiblePayloads,
  );
  return Object.freeze({ ...definition, delivery, ...(compatiblePayloads ? { compatiblePayloads } : {}) });
}

export function defineEventSubscriber<TPayload>(
  definition: EventSubscriberDefinition<TPayload>,
): EventSubscriberDefinition<TPayload> {
  assertBackgroundDefinitionKey(definition.key);
  assertBackgroundDefinitionRevision(definition.revision);
  if (
    !Number.isSafeInteger(definition.maxAttempts) ||
    definition.maxAttempts < 1 ||
    definition.maxAttempts > 100
  )
    throw new Error(`Invalid Subscriber max attempts for ${definition.key}`);
  assertBackgroundReplaySafety(definition.replaySafety, definition.key);
  if (definition.queueKey !== undefined) assertBackgroundDefinitionKey(definition.queueKey);
  return Object.freeze({ ...definition });
}

export function eventPayloadSchema<T>(definition: EventDefinition<T>, version: number) {
  return version === definition.version ? definition.payload : definition.compatiblePayloads?.[version];
}

export function parseEventPayload<T>(
  definition: EventDefinition<T>,
  payload: unknown,
  version = definition.version,
): T {
  try {
    const schema = eventPayloadSchema(definition, version);
    if (!schema) throw new TypeError(`Unsupported payload version for ${definition.key}: ${version}`);
    const result = schema.safeParse(payload);
    if (!result.success) throw new SchemaParseError(result.issues);
    return result.data;
  } catch (error) {
    if (error instanceof InvalidBackgroundPayloadError) throw error;
    throw new InvalidBackgroundPayloadError(
      `Invalid payload for Event ${definition.key}`,
      { cause: error },
    );
  }
}
