import { z } from "zod";
import type { PaymentNotification } from "@admin/api/modules/payment";
import { definePageAction, type PageActionResult, type PageAgent } from "@admin/common/agent/runtime";

type NotificationState = {
  checkoutId: string;
  deliveryId?: string;
  jobId?: string;
  page: number;
  status: "loading" | "error" | "ready";
  refreshing: boolean;
  items: readonly PaymentNotification[];
  hasNext: boolean;
};

function attemptSummary(item: { id: string; status: string; attemptCount: number; maxAttempts: number; error: string | null }) {
  return {
    id: item.id, status: item.status, attemptCount: item.attemptCount, maxAttempts: item.maxAttempts,
    hasError: Boolean(item.error),
  };
}

export function paymentNotificationAgent(state: NotificationState, revision: string): PageAgent {
  const { checkoutId, deliveryId, jobId, page, status, refreshing, items, hasNext } = state;
  const context = {
    recordType: "payment-notifications", surface: "panel", checkoutId, deliveryId: deliveryId ?? null,
    jobId: jobId ?? null, page, status, refreshing,
  };
  return {
    context,
    actions: {
      inspect: definePageAction({
        readOnly: true,
        description: "Read the open checkout notification scope, publication and event states, and delivery counts for the current page.",
        input: z.strictObject({}),
        run: () => ({ status: "ok", output: {
          ...context, revision, hasNext: status === "ready" ? hasNext : null,
          events: status === "ready" ? items.map(({ objectId, version, eventKey, createdAt, publication, event }, eventIndex) => ({
            eventIndex, objectId, version, eventKey, createdAt, publication: publication ? attemptSummary(publication) : null,
            eventId: event?.eventId ?? null, eventStatus: event?.status ?? null, deliveryCount: event?.deliveries.length ?? null,
          })) : null,
        } }),
      }),
      readDeliveries: definePageAction({
        readOnly: true,
        description: "Read delivery statuses and retry counts for the eventIndex and revision from inspect. Use nextOffset to continue. A delivery filter selects the event; compare delivery IDs to find the requested delivery.",
        input: z.strictObject({
          revision: z.uuid(), eventIndex: z.number().int().min(0),
          offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(50).default(20),
        }),
        run: ({ revision: expected, eventIndex, offset, limit }): PageActionResult => {
          if (status !== "ready") return { status: "unavailable", output: { reason: "notifications_not_ready" } };
          if (expected !== revision) return { status: "unavailable", output: { reason: "notifications_changed" } };
          const event = items[eventIndex]?.event;
          if (!event) return { status: "unavailable" };
          const rows = event.deliveries.slice(offset, offset + limit).map((item) => ({
            ...attemptSummary(item), subscriberKey: item.subscriberKey, updatedAt: item.updatedAt,
          }));
          const end = offset + rows.length;
          return { status: "ok", output: {
            revision, eventId: event.eventId, rows, nextOffset: end < event.deliveries.length ? end : null,
          } };
        },
      }),
    },
  };
}
