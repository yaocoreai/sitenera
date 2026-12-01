export type Money = Readonly<{ amount: number; currency: string }>;
export type PaymentSubject = Readonly<{ kind: string; id: string }>;
export type PaymentReference = Readonly<{ kind: string; id: string }>;
export type CheckoutLine = Readonly<{ name: string; unitAmount: number; quantity: number }>;

export type CheckoutPurchase =
  | Readonly<{ kind: "one_time"; amount: Money; description: string; lineItems?: readonly CheckoutLine[] }>
  | Readonly<{ kind: "recurring"; amount: Money; description: string; interval: "month" | "year"; trialDays?: number }>;

export type PaymentCapabilities = Readonly<{
  oneTime: boolean;
  recurring: boolean;
  adHocAmount: boolean;
  trial: boolean;
  refund: "none" | "full" | "partial";
  cancellation: readonly ("now" | "period_end")[];
}>;

export type CheckoutStatus = "creating" | "open" | "completed" | "expired" | "failed" | "unknown";
export type ChargeStatus = "pending" | "succeeded" | "failed";
export type RefundStatus = "pending" | "succeeded" | "failed" | "unknown";
export type SubscriptionStatus = "pending" | "trialing" | "active" | "past_due" | "paused" | "canceled" | "ended";

export type CheckoutClientAction = Readonly<{ sdk: string; data: Readonly<Record<string, unknown>> }>;

export type Checkout = Readonly<{
  id: string;
  driver: string;
  subject: PaymentSubject;
  reference: PaymentReference;
  status: CheckoutStatus;
  url?: string;
  clientAction?: CheckoutClientAction;
  chargeStatus?: ChargeStatus;
  subscriptionStatus?: SubscriptionStatus;
}>;
export type Charge = Readonly<{
  id: string;
  checkoutId: string;
  version: number;
  amount: Money;
  refundedAmount: number;
  status: ChargeStatus;
}>;
export type Refund = Readonly<{ id: string; chargeId: string; amount: Money; status: RefundStatus; version: number }>;
export type Subscription = Readonly<{
  id: string;
  checkoutId: string;
  version: number;
  status: SubscriptionStatus;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd?: string;
  trialEnd?: string;
}>;

export interface Payment {
  describeDrivers(): Promise<readonly import("./driver-settings.ts").PaymentDriverSettings[]>;
  updateDriverSettings(input: Readonly<{ driver: string; values: unknown; version: number; actor: string }>): Promise<void>;
  receiveWebhook(input: Readonly<{ driver: string; body: Uint8Array; headers: Headers }>): Promise<void>;
  processWebhook(webhookId: string): Promise<void>;
  reconcileDrivers(now: number): Promise<void>;
  listMethods(): Promise<readonly Readonly<{ key: string; capabilities: PaymentCapabilities }>[]>;
  testDriver(input: Readonly<{ driver: string }>): Promise<Readonly<{ accountId: string; mode: "test" | "live" }>>;
  getOwnedCheckout(input: Readonly<{ id: string; subject: PaymentSubject; open?: boolean }>): Promise<Checkout | null>;
  validateNewCheckout(input: Parameters<Payment["createCheckout"]>[0]): Promise<void>;
  createCheckout(input: Readonly<{
    driver: string;
    subject: PaymentSubject;
    reference: PaymentReference;
    purchase: CheckoutPurchase;
    idempotencyKey: string;
    returnUrl: string;
    cancelUrl: string;
  }>): Promise<Checkout>;
  getCheckout(id: string): Promise<Checkout | null>;
  getCharge(id: string): Promise<Charge | null>;
  getSubscription(id: string): Promise<Subscription | null>;
  createRefund(input: Readonly<{ chargeId: string; amount?: Money; idempotencyKey: string; actor?: string }>): Promise<Refund>;
  getRefund(id: string): Promise<Refund | null>;
  cancelSubscription(input: Readonly<{
    subscriptionId: string;
    when: "now" | "period_end";
    idempotencyKey: string;
    actor?: string;
  }>): Promise<Subscription>;
}

export type VerifiedPaymentEvent = Readonly<{
  id: string;
  type: string;
  live: boolean;
  account?: string;
  data: Readonly<Record<string, unknown>>;
}>;

export function assertMoney(value: Money): void {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Number.isSafeInteger(value.amount) || value.amount <= 0 ||
    typeof value.currency !== "string" || !/^[A-Z]{3}$/.test(value.currency)) {
    throw new TypeError("Invalid payment amount or currency");
  }
}

export function assertCheckoutLines(lines: readonly CheckoutLine[], amount: Money): void {
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 100) throw new TypeError("Invalid checkout line items");
  let total = 0n;
  for (const line of lines) {
    if (!line || typeof line.name !== "string" || !line.name.trim() || line.name.length > 500 ||
      !Number.isSafeInteger(line.unitAmount) || line.unitAmount < 0 || !Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 9999) throw new TypeError("Invalid checkout line items");
    total += BigInt(line.unitAmount) * BigInt(line.quantity);
  }
  if (total !== BigInt(amount.amount)) throw new TypeError("Checkout line items do not match amount");
}
