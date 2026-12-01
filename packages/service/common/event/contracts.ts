import type { EventDefinition } from "./definition.ts";
import type {
  EventDeliveryEnvelope,
  QueueConsumeOutcome,
  QueueDeliveryContext,
} from "../queue/service.ts";
import type { BackgroundReplaySafety } from "../queue/service.ts";

export type EventDescriptor = Readonly<{ key: string; version: number }>;
export type SubscriberDescriptor = Readonly<{
  key: string;
  revision: number;
  event: EventDescriptor;
  maxAttempts: number;
  replaySafety: BackgroundReplaySafety;
}>;

export interface Event {
  describe(): Readonly<{
    events: readonly EventDescriptor[];
    subscribers: readonly SubscriberDescriptor[];
  }>;
  publish<TPayload>(
    input: Readonly<{
      event: EventDefinition<TPayload>;
      payload: TPayload;
      traceId?: string;
      dedupeKey?: string;
      firstAttempt?: "inline";
    }>,
  ): Promise<Readonly<{ eventId: string; deliveries: number }>>;
  consumeDelivery(
    envelope: EventDeliveryEnvelope,
    delivery: QueueDeliveryContext,
  ): Promise<QueueConsumeOutcome>;
}
