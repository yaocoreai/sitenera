import { requestService } from "../http/function";

export type PaymentPage<T> = Readonly<{ items: readonly T[]; total: number; page: number; pageSize: number; pageCount: number }>;
export type PaymentRecordKind = "checkouts" | "charges" | "refunds" | "subscriptions" | "webhooks" | "operations";
export type PaymentStateStatistics = { groups: Partial<Record<PaymentRecordKind, { status: string; count: number; review: number }[]>> };
export type PaymentStatistics = PaymentStateStatistics & { from: string; to: string; money: { mode: string; currency: string; count: number; received: number | null; refunded: number | null; reserved: number | null }[]; trend: { kind: string; day: string; count: number }[]; providers: { driver: string; count: number }[] };
export type PaymentListFilters = Readonly<{ status?: string; mode?: "test" | "live"; account?: string; id?: string; reconciliation?: "needed" | "clear"; pageSize?: number }>;
type PaymentScope = Readonly<{ driver: string; account: string; mode: string }>;
export type PaymentCheckout = PaymentScope & Readonly<{ id: string; provider_checkout_id: string | null; subject_kind: string; subject_id: string; reference_kind: string; reference_id: string; amount: number; currency: string; status: string; reconcile_error: string | null; created_at: string }>;
export type PaymentCharge = PaymentScope & Readonly<{ id: string; provider_charge_id: string; checkout_id: string; amount: number; currency: string; refunded_amount: number; refund_reserved: number; status: string; created_at: string }>;
export type PaymentRefund = PaymentScope & Readonly<{ id: string; provider_refund_id: string | null; charge_id: string; amount: number; currency: string; status: string; created_at: string }>;
export type PaymentSubscription = PaymentScope & Readonly<{ id: string; provider_subscription_id: string; checkout_id: string; status: string; cancel_at_period_end: number; current_period_end: string | null; trial_end: string | null; reconcile_error: string | null; created_at: string }>;
export type PaymentOperation = PaymentScope & Readonly<{ id: string; kind: string; object_id: string; provider_idempotency_key: string; retry_until: string | null; status: string; error: string | null; created_at: string }>;
export type PaymentWebhook = PaymentScope & Readonly<{ id: string; provider_event_id: string; event_type: string; status: string; error: string | null; created_at: string }>;
export type PaymentNotification = Readonly<{ objectId: string; version: number; eventKey: string; createdAt: string; publication: null | Readonly<{ id: string; key: string; status: string; maxAttempts: number; attemptCount: number; error: string | null }>; event: null | Readonly<{ eventId: string; status: string; deliveries: readonly Readonly<{ id: string; subscriberKey: string; status: string; maxAttempts: number; attemptCount: number; error: string | null; updatedAt: string }>[] }> }>;
export type FailedPaymentNotification = Readonly<{ id: string; eventKey: string; subscriberKey: string; status: string; updatedAt: string; checkoutId: string | null }>;
export type FailedPaymentPublication = Readonly<{ id: string; eventKey: string | null; status: string; updatedAt: string; checkoutId: string | null }>;
export type PaymentDriverSettings = Readonly<{
  key: string; label: string; version: number; webhook: boolean; webhookPath?: string;
  capabilities: Readonly<{ cancellation: readonly ("now" | "period_end")[] }>;
  fields: readonly Readonly<{ key: string; label: string; type: "text" | "secret" | "switch" | "select"; group: "connection" | "credentials"; placeholder?: string; options?: readonly Readonly<{ value: string; label: string }>[] }>[];
  values: Readonly<Record<string, string | boolean>>; secretsSet: readonly string[];
}>;
export const paymentApi = {
  statistics: (filters: Pick<PaymentListFilters, "mode"> = {}) => requestService<PaymentStatistics>("GET", "admin/payment/statistics", filters),
  stateStatistics: ({ pageSize: _pageSize, ...filters }: PaymentListFilters & { kind: PaymentRecordKind }) => requestService<PaymentStateStatistics>("GET", "admin/payment/statistics", filters),
  drivers: () => requestService<readonly PaymentDriverSettings[]>("GET", "admin/payment/driver-list"),
  updateDriver: (input: { driver: string; version: number; values: Record<string, string | boolean | null> }) => requestService<void>("PATCH", "admin/payment/driver-update", input),
  notifications: (checkoutId: string, page: number, deliveryId?: string, jobId?: string) => requestService<{ items: readonly PaymentNotification[]; page: number; hasNext: boolean }>("GET", "admin/payment/notification-list", { checkoutId, page, ...(deliveryId ? { deliveryId } : {}), ...(jobId ? { jobId } : {}) }),
  failedNotifications: (page: number) => requestService<{ items: readonly FailedPaymentNotification[]; page: number; hasNext: boolean; total: number }>("GET", "admin/payment/failed-notification-list", { page }),
  failedPublications: (page: number) => requestService<{ items: readonly FailedPaymentPublication[]; page: number; hasNext: boolean; total: number }>("GET", "admin/payment/failed-publication-list", { page }),
  retryPublication: (checkoutId: string, jobId: string) => requestService<{ replayed: number; dispatched: number; dispatchFailed: number; waiting: number }>("POST", "admin/payment/publication-retry", { checkoutId, jobId }),
  retryNotification: (checkoutId: string, deliveryId: string) => requestService<{ replayed: number; dispatched: number; dispatchFailed: number; waiting: number }>("POST", "admin/payment/notification-retry", { checkoutId, deliveryId }),
  checkouts: (page: number, filters: PaymentListFilters = {}) => requestService<PaymentPage<PaymentCheckout>>("GET", "admin/payment/checkout-list", { page, pageSize: 20, ...filters }),
  charges: (page: number, filters: PaymentListFilters = {}) => requestService<PaymentPage<PaymentCharge>>("GET", "admin/payment/charge-list", { page, pageSize: 20, ...filters }),
  refunds: (page: number, filters: PaymentListFilters = {}) => requestService<PaymentPage<PaymentRefund>>("GET", "admin/payment/refund-list", { page, pageSize: 20, ...filters }),
  subscriptions: (page: number, filters: PaymentListFilters = {}) => requestService<PaymentPage<PaymentSubscription>>("GET", "admin/payment/subscription-list", { page, pageSize: 20, ...filters }),
  operations: (page: number, filters: PaymentListFilters = {}) => requestService<PaymentPage<PaymentOperation>>("GET", "admin/payment/operation-list", { page, pageSize: 20, ...filters }),
  webhooks: (page: number, filters: PaymentListFilters = {}) => requestService<PaymentPage<PaymentWebhook>>("GET", "admin/payment/webhook-list", { page, pageSize: 20, ...filters }),
  testDriver: (driver: string) => requestService<{ accountId: string; mode: "test" | "live" }>("POST", "admin/payment/driver-test", { driver }),
  cancel: (input: { subscriptionId: string; when: "now" | "period_end"; idempotencyKey: string }) =>
    requestService<{ id: string; status: string; cancelAtPeriodEnd: boolean }>("POST", "admin/payment/cancel", input),
};
