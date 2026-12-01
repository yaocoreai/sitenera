import {
  assertBackgroundDefinitionKey,
  assertBackgroundDefinitionRevision,
} from "../definition-key.ts";
import {
  assertBackgroundReplaySafety,
  InvalidBackgroundPayloadError,
  type BackgroundReplaySafety,
} from "../error.ts";
import { SchemaParseError, type Schema } from "@platform/schema/index.ts";
import { validateCompatibleBackgroundPayloads, type CompatibleBackgroundPayloads } from "../compatibility.ts";

export type JobPayloadInput = Readonly<{
  version: number;
  payload: unknown;
}>;

export type JobDelivery = "persistent" | "direct";

export type JobDefinition<TPayload = unknown> = Readonly<{
  key: string;
  revision?: number;
  payloadVersion: number;
  delivery: JobDelivery;
  defaultQueueKey: string;
  maxAttempts: number;
  replaySafety: BackgroundReplaySafety;
  payload: Schema<unknown, TPayload>;
  compatiblePayloads?: CompatibleBackgroundPayloads<TPayload>;
}>;

export function defineJob<TPayload>(
  definition: JobDefinition<TPayload>,
): JobDefinition<TPayload> {
  assertBackgroundDefinitionKey(definition.key);
  assertBackgroundDefinitionKey(definition.defaultQueueKey);
  assertBackgroundDefinitionRevision(definition.revision);
  if (definition.delivery !== "persistent" && definition.delivery !== "direct")
    throw new Error(`Invalid Job delivery for ${definition.key}`);
  if (
    !Number.isSafeInteger(definition.payloadVersion) ||
    definition.payloadVersion < 1
  )
    throw new Error(`Invalid Job payload version for ${definition.key}`);
  if (
    !Number.isSafeInteger(definition.maxAttempts) ||
    definition.maxAttempts < 1 ||
    definition.maxAttempts > 100
  )
    throw new Error(`Invalid Job max attempts for ${definition.key}`);
  if (!definition.payload || typeof definition.payload.safeParse !== "function")
    throw new Error(`Job payload Schema is required for ${definition.key}`);
  assertBackgroundReplaySafety(definition.replaySafety, definition.key);
  const compatiblePayloads = validateCompatibleBackgroundPayloads(
    definition.key, definition.payloadVersion, definition.compatiblePayloads,
  );
  return Object.freeze({ ...definition, ...(compatiblePayloads ? { compatiblePayloads } : {}) });
}

export function jobPayloadSchema<T>(definition: JobDefinition<T>, version: number) {
  return version === definition.payloadVersion ? definition.payload : definition.compatiblePayloads?.[version];
}

export function parseJobPayload<T>(
  definition: JobDefinition<T>,
  input: JobPayloadInput,
): T {
  try {
    const payload = jobPayloadSchema(definition, input.version);
    if (!payload)
      throw new TypeError(
        `Unsupported payload version for ${definition.key}: ${input.version}`,
      );
    const result = payload.safeParse(input.payload);
    if (!result.success) throw new SchemaParseError(result.issues);
    return result.data;
  } catch (error) {
    if (error instanceof InvalidBackgroundPayloadError) throw error;
    throw new InvalidBackgroundPayloadError(
      `Invalid payload for Job ${definition.key}`,
      { cause: error },
    );
  }
}
