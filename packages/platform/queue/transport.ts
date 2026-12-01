
import { s, SchemaParseError, type Infer } from "@platform/schema/index.ts";

const transportIdentifier = s.string().trim().min(1).max(512);
const traceIdentifier = s.string().trim().min(1).max(512);

export const persistentJobEnvelopeSchema = s.object({
  kind: s.literal("job"),
  delivery: s.literal("persistent"),
  jobId: transportIdentifier,
  traceId: traceIdentifier,
});

export const directJobEnvelopeSchema = s.object({
  kind: s.literal("job"),
  delivery: s.literal("direct"),
  jobId: transportIdentifier,
  jobKey: transportIdentifier,
  queueKey: transportIdentifier,
  payloadVersion: s.integer().min(1),
  payload: s.unknown(),
  dedupeKey: transportIdentifier.optional(),
  traceId: traceIdentifier,
  createdAt: s.string().datetime(),
});

export const persistentEventDeliveryEnvelopeSchema = s.object({
  kind: s.literal("event-delivery"),
  delivery: s.literal("persistent"),
  deliveryId: transportIdentifier,
  traceId: traceIdentifier,
});

export const directEventDeliveryEnvelopeSchema = s.object({
  kind: s.literal("event-delivery"),
  delivery: s.literal("direct"),
  eventId: transportIdentifier,
  eventKey: transportIdentifier,
  eventVersion: s.integer().min(1),
  subscriberKey: transportIdentifier,
  queueKey: transportIdentifier,
  payload: s.unknown(),
  traceId: traceIdentifier,
  createdAt: s.string().datetime(),
});

export const eventDeliveryEnvelopeSchema = s.union([
  persistentEventDeliveryEnvelopeSchema,
  directEventDeliveryEnvelopeSchema,
] as const);

export const backgroundTransportEnvelopeSchema = s.union([
  persistentJobEnvelopeSchema,
  directJobEnvelopeSchema,
  persistentEventDeliveryEnvelopeSchema,
  directEventDeliveryEnvelopeSchema,
] as const);

export type PersistentJobEnvelope = Infer<typeof persistentJobEnvelopeSchema>;
export type DirectJobEnvelope = Infer<typeof directJobEnvelopeSchema>;
export type PersistentEventDeliveryEnvelope = Infer<
  typeof persistentEventDeliveryEnvelopeSchema
>;
export type DirectEventDeliveryEnvelope = Infer<
  typeof directEventDeliveryEnvelopeSchema
>;
export type EventDeliveryEnvelope = Infer<typeof eventDeliveryEnvelopeSchema>;
export type BackgroundTransportEnvelope = Infer<typeof backgroundTransportEnvelopeSchema>;

export function parseBackgroundTransportEnvelope(
  input: unknown,
): BackgroundTransportEnvelope {
  const parsed = backgroundTransportEnvelopeSchema.safeParse(input);
  if (!parsed.success)
    throw new SchemaParseError(parsed.issues);
  return parsed.data;
}

export type QueueDeliveryContext = Readonly<{
  attempt: number;
  signal?: AbortSignal;
  now?: string;
}>;

export type QueueBatchMessage = Readonly<{
  body: unknown;
  queueKey?: string;
  delaySeconds?: number;
}>;

export class QueueBatchSendError extends Error {
  readonly #unconfirmed: readonly QueueBatchMessage[];

  constructor(unconfirmed: readonly QueueBatchMessage[], cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "QueueBatchSendError";
    this.#unconfirmed = unconfirmed;
  }

  get unconfirmed() {
    return this.#unconfirmed;
  }
}

export function unconfirmedQueueBatchMessages<T extends QueueBatchMessage>(
  error: unknown,
  messages: readonly T[],
): readonly T[] {
  if (!(error instanceof QueueBatchSendError)) return messages;
  const pending = new Set(error.unconfirmed);
  const matching = messages.filter((message) => pending.has(message));
  return matching.length === pending.size && matching.length > 0 ? matching : messages;
}

export interface QueueProducer {
  send(
    message: unknown,
    options?: Readonly<{ queueKey?: string; delaySeconds?: number }>,
  ): Promise<void>;
  sendBatch?(messages: readonly QueueBatchMessage[]): Promise<void>;
}

export interface QueueRuntime extends QueueProducer {
  availableCatchupSlots?(): number;
  waitForCatchupCapacity?(deadlineMs: number, signal?: AbortSignal): Promise<boolean>;
  startConsumers?(
    consumer: (message: unknown, attempts: number) => Promise<QueueConsumeOutcome>,
    onError?: (error: unknown) => void,
  ): Promise<void>;
  close?(): Promise<void>;
}
export type QueueConsumeOutcome =
  | Readonly<{ status: "completed" }>
  | Readonly<{ status: "retry"; retryAt?: string }>
  | Readonly<{ status: "dead-letter"; queueKey: string }>;
