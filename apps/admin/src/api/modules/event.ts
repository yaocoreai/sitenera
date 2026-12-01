import { requestService } from "../http/function";

export const eventReplayableStatuses = [
  "dispatch_failed",
  "consume_failed",
  "dead_letter",
  "unknown_outcome",
] as const;

export type EventReplayableStatus = (typeof eventReplayableStatuses)[number];
export type EventConsumer = "running" | "idle" | "stalled" | "disabled";

export type EventDescriptor = Readonly<{ key: string; version: number }>;

export type SubscriberDescriptor = Readonly<{
  key: string;
  revision: number;
  event: EventDescriptor;
  maxAttempts: number;
  replaySafety: "safe" | "idempotent" | "manual";
}>;

export type EventRegistry = Readonly<{
  events: readonly EventDescriptor[];
  subscribers: readonly SubscriberDescriptor[];
}>;

export type EventStats = Readonly<{
  total: number;
  byStatus: Readonly<Record<string, number>>;
}>;

export type EventRuntime = Readonly<{
  checkedAt: string;
  ready: number;
  oldestReadyAt: string | null;
  running: number;
  consumer: EventConsumer;
  deliveries: EventStats;
  events: EventStats;
}>;

export type EventDelivery = Readonly<{
  id: string;
  eventId: string;
  eventKey: string;
  eventVersion: number;
  eventStatus: string;
  subscriberKey: string;
  queueKey: string;
  status: string;
  maxAttempts: number;
  attemptCount: number;
  availableAt: string;
  currentAttemptId: string | null;
  leaseUntil: string | null;
  dispatchedAt: string | null;
  handledAt: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}>;

export type EventRecord = Readonly<{
  id: string;
  eventKey: string;
  eventVersion: number;
  payload: unknown;
  deliveryPlan: unknown;
  status: string;
  dedupeKey: string | null;
  occurredAt: string;
  traceId: string | null;
  createdAt: string;
}>;

export type EventDeliveryAttempt = Readonly<{
  id: string;
  deliveryId: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
}>;

export type EventDeliveryDetail = Readonly<{
  delivery: EventDelivery;
  event?: EventRecord;
  attempts: readonly EventDeliveryAttempt[];
}>;

export type EventDeliveryListQuery = Readonly<{
  eventKey?: string;
  subscriberKey?: string;
  eventId?: string;
  status?: string;
  cursor?: string;
  limit?: number;
}>;

export type EventDeliveryList = Readonly<{
  items: readonly EventDelivery[];
  nextCursor?: string;
  limit: number;
  stats: EventStats;
}>;

export type EventReplayInput = Readonly<{
  statuses: readonly EventReplayableStatus[];
  deliveryId?: string;
  deliveryIds?: readonly string[];
  eventId?: string;
  eventKey?: string;
  subscriberKey?: string;
}>;

export type EventReplayResult = Readonly<{
  replayed: number;
  dispatched: number;
  dispatchFailed: number;
  waiting: number;
}>;

export const eventApi = {
  readRegistry: () => requestService<EventRegistry>("GET", "admin/event/registry-read"),
  readRuntime: () => requestService<EventRuntime>("GET", "admin/event/runtime-read"),
  listDeliveries: (input: EventDeliveryListQuery = {}) =>
    requestService<EventDeliveryList>("GET", "admin/event/delivery-list", input),
  readDelivery: (deliveryId: string) =>
    requestService<EventDeliveryDetail>("GET", "admin/event/delivery-read", { deliveryId }),
  replay: (input: EventReplayInput) =>
    requestService<EventReplayResult>("POST", "admin/event/delivery-replay", input),
};
