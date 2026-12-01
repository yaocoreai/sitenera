import { validateDriverFields, type PaymentDriverField } from "./driver-settings.ts";
import { type PaymentCapabilities } from "./contracts.ts";
import type { Subscription } from "./contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../queue/model/contracts.ts";
import type { CheckoutDriver } from "./checkout.ts";
import type { RefundDriver } from "./refund.ts";
import type { SubscriptionDriver, SubscriptionReader } from "./subscription.ts";

export type PaymentDriver = CheckoutDriver & Partial<Omit<RefundDriver, "getAccount">> & Partial<Omit<SubscriptionDriver, "getAccount">> & Readonly<{
  openCheckout?(input: Readonly<{ action: import("./contracts.ts").CheckoutClientAction; subjectIdentity: string }>): Promise<Readonly<{ url: string }>>;
}>;
export type PaymentDriverFactory = (input: PaymentSourceSettings) => PaymentDriver;
export type PaymentSourceSettings = Readonly<{ accountId: string; mode: "test" | "live"; apiKey: string; options?: Readonly<Record<string, string | boolean>> }>;
export type CheckoutSettings = PaymentSourceSettings & Readonly<{ enabled: boolean }>;

export type PaymentDriverDefinition = Readonly<{
  key: string;
  settings?: Readonly<{ label: string; fields: readonly PaymentDriverField[] }>;
  capabilities: PaymentCapabilities;
  idempotencyWindowMs: number;
  checkoutReplaySafety?: "idempotent" | "manual";
  refundReplaySafety?: "idempotent" | "manual";
  singleRefundPerCharge?: boolean;
  cancellationReplaySafety?: "idempotent" | "manual";
  createCheckoutId?(): string;
  validateCheckoutInput?(input: Readonly<{ purchase: import("./contracts.ts").CheckoutPurchase; returnUrl: string; cancelUrl: string }>): void;
  parseSourceSettings(value: Readonly<Record<string, unknown>>): PaymentSourceSettings;
  parseCheckoutSettings(value: Readonly<Record<string, unknown>>): CheckoutSettings;
  webhook?: Readonly<{
    path?: string;
    receive(deps: Readonly<{ database: Database; config: import("../config/contracts.ts").Config; queue: Queue }>, input: Readonly<{ body: Uint8Array; headers: Headers }>): Promise<unknown>;
    process(deps: Readonly<{ database: Database; config: import("../config/contracts.ts").Config; queue: Queue }>, webhookId: string): Promise<void>;
  }>;
  reconcile?(deps: Readonly<{ database: Database; config: import("../config/contracts.ts").Config; queue: Queue }>, now: number): Promise<void>;
  reconcileSubscription?(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{ account: string; mode: "test" | "live"; providerSubscriptionId: string; reader: SubscriptionReader }>): Promise<Subscription>;
  load: () => Promise<PaymentDriverFactory>;
}>;

export function definePaymentDriver(definition: PaymentDriverDefinition): PaymentDriverDefinition {
  if (!definition || typeof definition !== "object" || Array.isArray(definition) || typeof definition.key !== "string" ||
    !/^[a-z][a-z0-9_-]{0,63}$/.test(definition.key) || typeof definition.load !== "function" || typeof definition.parseCheckoutSettings !== "function" || typeof definition.parseSourceSettings !== "function") {
    throw new TypeError("Invalid payment driver definition");
  }
  if (definition.settings) {
    if (typeof definition.settings.label !== "string" || !definition.settings.label || !Array.isArray(definition.settings.fields)) throw new TypeError("Invalid payment driver settings definition");
    validateDriverFields(definition.settings.fields);
  }
  const caps = definition.capabilities;
  if (!Number.isSafeInteger(definition.idempotencyWindowMs) || definition.idempotencyWindowMs < 1 || definition.idempotencyWindowMs > 365 * 24 * 60 * 60 * 1000) throw new TypeError("Invalid payment retry window");
  for (const safety of [definition.checkoutReplaySafety, definition.refundReplaySafety, definition.cancellationReplaySafety]) {
    if (safety !== undefined && safety !== "idempotent" && safety !== "manual") throw new TypeError("Invalid payment replay safety");
  }
  if (definition.createCheckoutId !== undefined && typeof definition.createCheckoutId !== "function") throw new TypeError("Invalid checkout ID generator");
  if (definition.singleRefundPerCharge !== undefined && typeof definition.singleRefundPerCharge !== "boolean") throw new TypeError("Invalid refund limit");
  if (definition.validateCheckoutInput !== undefined && typeof definition.validateCheckoutInput !== "function") throw new TypeError("Invalid checkout validator");
  if (!caps || typeof caps.oneTime !== "boolean" || typeof caps.recurring !== "boolean" || typeof caps.adHocAmount !== "boolean" ||
    typeof caps.trial !== "boolean" || !["none", "full", "partial"].includes(caps.refund) || !Array.isArray(caps.cancellation) ||
    caps.cancellation.some((when) => when !== "now" && when !== "period_end")) throw new TypeError("Invalid payment driver capabilities");
  if (definition.webhook !== undefined && (typeof definition.webhook.receive !== "function" || typeof definition.webhook.process !== "function")) throw new TypeError("Invalid payment webhook driver");
  if (definition.webhook?.path !== undefined && !/^\/_\/public\/payment\/[a-z0-9-]+$/.test(definition.webhook.path)) throw new TypeError("Invalid payment webhook path");
  if (definition.reconcile !== undefined && typeof definition.reconcile !== "function") throw new TypeError("Invalid payment driver reconciler");
  if (definition.reconcileSubscription !== undefined && typeof definition.reconcileSubscription !== "function") throw new TypeError("Invalid payment subscription reconciler");
  if ((caps.recurring || caps.cancellation.length > 0) && !definition.reconcileSubscription) throw new TypeError("Payment subscription reconciler is required");
  return Object.freeze({ ...definition, capabilities: Object.freeze({ ...caps, cancellation: Object.freeze([...caps.cancellation]) }) });
}

export function definePaymentRegistry(input: Readonly<{ drivers: readonly PaymentDriverDefinition[] }>) {
  const drivers = input.drivers.map(definePaymentDriver);
  const keys = new Set<string>();
  for (const driver of drivers) {
    if (keys.has(driver.key)) throw new TypeError(`Duplicate payment driver: ${driver.key}`);
    keys.add(driver.key);
  }
  return Object.freeze({ drivers: Object.freeze(drivers) });
}
