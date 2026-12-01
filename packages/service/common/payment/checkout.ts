import { orm } from "@platform/database/builder.ts";
import { expr, increment } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../config/contracts.ts";
import { isDatabaseConstraintError } from "../database/error.ts";
import { assertCheckoutLines, assertMoney, type Checkout, type CheckoutClientAction, type CheckoutLine, type Payment } from "./contracts.ts";
import type { Queue } from "../queue/model/contracts.ts";
import { isWorkersPlatformLimitError } from "../queue/service.ts";
import { reconcileStripeSubscription } from "./drivers/stripe-subscription.ts";
import type { CheckoutSettings, PaymentSourceSettings } from "./registry.ts";
import { capPaymentRetryDeadline, paymentRetryAllowed, paymentRetryDeadline } from "./retry-window.ts";
import { assertStripeCheckoutReturnUrls, checkoutReturnUrl } from "./return-url.ts";
import { paymentSubjectIdentity } from "./subject-identity.ts";

type CheckoutInput = Parameters<Payment["createCheckout"]>[0];
type ProviderCheckoutRequest = Readonly<{
  idempotencyKey: string;
  checkoutId: string;
  subjectIdentity: string;
  successUrl: string;
  cancelUrl: string;
  kind: "one_time" | "recurring";
  price: Readonly<{ amount: { amount: number; currency: string }; description: string; interval?: "month" | "year" }>;
  trialDays?: number;
  lineItems?: readonly CheckoutLine[];
  fixedCurrency?: string;
}>;
export type CheckoutExpectation = Readonly<{
  checkoutId: string; mode: "test" | "live"; kind: "one_time" | "recurring";
  amount: Readonly<{ amount: number; currency: string }>; trial: boolean; successUrl: string; cancelUrl: string;
}>;
export type CheckoutDriver = Readonly<{
  getAccount(): Promise<Readonly<Record<string, unknown>>>;
  createCheckout(input: ProviderCheckoutRequest): Promise<Readonly<Record<string, unknown>>>;
  normalizeCheckout(result: Readonly<Record<string, unknown>>, expected: CheckoutExpectation): Readonly<{ id: string }> & ({ url: string; clientAction?: never } | { url?: never; clientAction: CheckoutClientAction });
}>;
type CheckoutRow = Readonly<{
  id: string; driver: string; subject_kind: string; subject_id: string; reference_kind: string;
  reference_id: string; status: Checkout["status"]; url: string | null; client_action: string | null;
}>;
type OperationRow = Readonly<{
  id: string; object_id: string; fingerprint: string; provider_idempotency_key: string; retry_until: string | null; created_at: string;
}>;
type ResolvedPurchase = import("./contracts.ts").CheckoutPurchase & Readonly<{ fixedCurrency?: string }>;

export type CheckoutDependencies = Readonly<{
  database: Database;
  config: Config;
  allowedOrigins: readonly string[];
  expectedScope?: Readonly<{ account: string; mode: "test" | "live" }>;
  retryWindowMs(key: string): number;
  checkoutReplaySafety?(key: string): "idempotent" | "manual";
  createCheckoutId?(key: string): string;
  validateProviderCheckout?(key: string, input: CheckoutInput): void;
  parseCheckoutSettings(key: string, value: Readonly<Record<string, unknown>>): CheckoutSettings;
  resolveDriver(input: { key: string; settings: PaymentSourceSettings }): Promise<CheckoutDriver>;
}>;

export function createCheckoutService(deps: CheckoutDependencies) {
  const database = deps.database;
  const readCheckout = async (id: string): Promise<Checkout | null> => {
    const db = orm(database);
    const row = await db
      .table("payment_checkout")
      .select(
        "id",
        "driver",
        "subject_kind",
        "subject_id",
        "reference_kind",
        "reference_id",
        "status",
        "url",
        "client_action",
      )
      .where("id", id)
      .first<CheckoutRow>();
    return row ? {
      id: row.id, driver: row.driver,
      subject: { kind: row.subject_kind, id: row.subject_id },
      reference: { kind: row.reference_kind, id: row.reference_id },
      status: row.status, ...(row.url ? { url: row.url } : {}),
      ...(row.status === "open" && row.client_action ? { clientAction: parseCheckoutClientAction(JSON.parse(row.client_action)) } : {}),
    } : null;
  };
  return Object.freeze({
    getCheckout: readCheckout,
    async validateNewCheckout(input: CheckoutInput): Promise<void> {
      input = structuredClone(input);
      validateCheckout(input, deps.allowedOrigins);
      const record = await deps.config.get(`payment.driver.${input.driver}`);
      const config = record?.value;
      if (!record || record.visibility !== "private" || !config || typeof config !== "object" || Array.isArray(config)) throw new Error("Payment driver is not configured");
      const settings = deps.parseCheckoutSettings(input.driver, config as Readonly<Record<string, unknown>>);
      if (deps.expectedScope && (deps.expectedScope.account !== settings.accountId || deps.expectedScope.mode !== settings.mode)) throw new Error("Payment source configuration changed");
      if (!settings.enabled) throw new Error("Payment driver is disabled");
      deps.validateProviderCheckout?.(input.driver, input);
    },
    async createCheckout(input: CheckoutInput): Promise<Checkout> {
      input = structuredClone(input);
      validateCheckout(input, deps.allowedOrigins);
      const record = await deps.config.get(`payment.driver.${input.driver}`);
      const config = record?.value;
      if (!record || record.visibility !== "private" || !config || typeof config !== "object" || Array.isArray(config)) {
        throw new Error("Payment driver is not configured");
      }
      const settings = deps.parseCheckoutSettings(input.driver, config as Readonly<Record<string, unknown>>);
      const account = settings.accountId;
      const mode = settings.mode;
      if (deps.expectedScope && (deps.expectedScope.account !== account || deps.expectedScope.mode !== mode)) throw new Error("Payment source configuration changed");
      const requested = input.purchase.kind === "recurring" ? ["recurring", input.purchase.amount.amount, input.purchase.amount.currency, input.purchase.description, input.purchase.interval, input.purchase.trialDays ?? null]
        : ["one_time", input.purchase.amount.amount, input.purchase.amount.currency, input.purchase.description, ...(input.purchase.lineItems ? [input.purchase.lineItems] : [])];
      const fingerprint = await sha256(JSON.stringify([
        input.driver, account, mode, input.subject.kind, input.subject.id, input.reference.kind, input.reference.id,
        requested, input.returnUrl, input.cancelUrl,
      ]));
      const findOperation = () => orm(database)
        .table("payment_operation")
        .select(
          "id",
          "object_id",
          "fingerprint",
          "provider_idempotency_key",
          "retry_until",
          "created_at",
        )
        .where("kind", "checkout")
        .where("idempotency_key", input.idempotencyKey)
        .first<OperationRow>();
      let operation = await findOperation();
      let driver: CheckoutDriver | undefined;
      if (!operation) {
        if (settings.enabled !== true) throw new Error("Payment driver is disabled");
        deps.validateProviderCheckout?.(input.driver, input);
        const purchase = input.purchase;
        driver = await deps.resolveDriver({ key: input.driver, settings });
        const id = deps.createCheckoutId?.(input.driver) ?? crypto.randomUUID();
        if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,36}$/.test(id)) throw new TypeError("Invalid payment checkout ID");
        const operationId = crypto.randomUUID();
        const replaySafety = deps.checkoutReplaySafety?.(input.driver) ?? "idempotent";
        const providerKey = `sitenera-${replaySafety === "manual" ? "manual-" : ""}checkout-${operationId}`;
        const now = new Date().toISOString();
        const retryUntil = replaySafety === "manual" ? null : paymentRetryDeadline(deps.retryWindowMs(input.driver), Date.parse(now));
        try {
          const db = orm(database);
          await database.batch([
            db
              .table("payment_operation")
              .insert({
                id: operationId,
                driver: input.driver,
                account,
                mode,
                kind: "checkout",
                idempotency_key: input.idempotencyKey,
                fingerprint,
                provider_idempotency_key: providerKey,
                retry_until: retryUntil,
                object_id: id,
                status: "pending",
                created_at: now,
                updated_at: now,
              })
              .statement(),
            db
              .table("payment_checkout")
              .insert({
                id,
                driver: input.driver,
                account,
                mode,
                subject_kind: input.subject.kind,
                subject_id: input.subject.id,
                reference_kind: input.reference.kind,
                reference_id: input.reference.id,
                purchase_snapshot: JSON.stringify({
                  ...purchase,
                  ...(input.driver === "stripe" ? { fixedCurrency: purchase.amount.currency } : {}),
                }),
                amount: purchase.amount.amount,
                currency: purchase.amount.currency,
                return_url: input.returnUrl,
                cancel_url: input.cancelUrl,
                status: "creating",
                version: 1,
                created_at: now,
                updated_at: now,
              })
              .statement(),
          ]);
          operation = { id: operationId, object_id: id, fingerprint, provider_idempotency_key: providerKey, retry_until: retryUntil, created_at: now };
        } catch (error) {
          if (!isDatabaseConstraintError(error, "unique", "payment_operation")) throw error;
          operation = await findOperation();
          if (!operation) throw error;
        }
      }
      if (operation.fingerprint !== fingerprint) throw new Error("Payment idempotency key conflict");
      const existing = await readCheckout(operation.object_id);
      if (!existing) throw new Error("Payment checkout record is missing");
      if (existing.status !== "creating" && existing.status !== "unknown") return existing;
      const manual = operation.retry_until === null && operation.provider_idempotency_key.startsWith("sitenera-manual-checkout-");
      if (!manual && deps.checkoutReplaySafety?.(input.driver) === "manual") return existing;
      if (!manual) {
        const windowMs = deps.retryWindowMs(input.driver);
        const deadline = await capPaymentRetryDeadline(database, { operationId: operation.id, createdAt: operation.created_at, windowMs });
        if (!paymentRetryAllowed({ deadline, createdAt: operation.created_at, windowMs })) return existing;
      }
      const db = orm(database);
      const snapshot = await db
        .table("payment_checkout")
        .select("purchase_snapshot")
        .where("id", operation.object_id)
        .first<{ purchase_snapshot: string }>();
      if (!snapshot) throw new Error("Payment checkout snapshot is missing");
      const purchase = JSON.parse(snapshot.purchase_snapshot) as ResolvedPurchase;
      driver ??= await deps.resolveDriver({ key: input.driver, settings });
      let providerCalled = false;
      try {
        if ((await driver.getAccount()).id !== account) throw new Error("Payment API account mismatch");
        if (manual) {
          const db = orm(database);
          const claimed = await db
            .table("payment_operation")
            .where("id", operation.id)
            .where("status", "pending")
            .whereNull("retry_until")
            .update({
              status: "unknown",
              error: "Payment checkout outcome could not be confirmed",
              updated_at: new Date().toISOString(),
            })
            .run();
          if (!claimed.rowsWritten) return (await readCheckout(operation.object_id)) ?? existing;
        }
        providerCalled = true;
        const response = await driver.createCheckout({
          checkoutId: operation.object_id, idempotencyKey: operation.provider_idempotency_key,
          subjectIdentity: await paymentSubjectIdentity(input.subject.kind, input.subject.id),
          successUrl: checkoutReturnUrl(input.returnUrl, operation.object_id), cancelUrl: checkoutReturnUrl(input.cancelUrl, operation.object_id), kind: purchase.kind,
          price: {
            amount: purchase.amount, description: purchase.description,
            ...(purchase.kind === "recurring" ? { interval: purchase.interval } : {}),
          },
          ...(purchase.kind === "recurring" && purchase.trialDays ? { trialDays: purchase.trialDays } : {}),
          ...(purchase.fixedCurrency ? { fixedCurrency: purchase.fixedCurrency } : {}),
          ...(purchase.kind === "one_time" && "lineItems" in purchase && purchase.lineItems ? { lineItems: purchase.lineItems } : {}),
        });
        const result = driver.normalizeCheckout(response, { checkoutId: operation.object_id, mode, kind: purchase.kind, amount: purchase.amount,
          trial: purchase.kind === "recurring" && Boolean(purchase.trialDays),
          successUrl: checkoutReturnUrl(input.returnUrl, operation.object_id), cancelUrl: checkoutReturnUrl(input.cancelUrl, operation.object_id) });
        if (typeof result.id !== "string" || !result.id || (typeof result.url === "string") === (result.clientAction !== undefined)) throw new Error("Invalid provider checkout response");
        if (result.url !== undefined) {
          const checkoutUrl = new URL(result.url);
          if (checkoutUrl.protocol !== "https:" || checkoutUrl.username || checkoutUrl.password) throw new Error("Invalid provider checkout URL");
        }
        const clientAction = result.clientAction === undefined ? null : JSON.stringify(parseCheckoutClientAction(result.clientAction));
        const now = new Date().toISOString();
        const db = orm(database);
        await database.batch([
          db
            .table("payment_checkout")
            .where(
              expr.all(
                expr.eq(expr.col("id"), operation.object_id),
                expr.in(expr.col("status"), ["creating", "unknown"]),
                expr.any(
                  expr.isNull(expr.col("provider_checkout_id")),
                  expr.eq(expr.col("provider_checkout_id"), result.id),
                ),
              ),
            )
            .update({
              provider_checkout_id: result.id,
              url: result.url ?? null,
              client_action: clientAction,
              status: "open",
              version: expr.add(expr.col("version"), expr.number(1)),
              updated_at: now,
            })
            .statement(),
          db
            .table("payment_operation")
            .where(
              expr.all(
                expr.eq(expr.col("object_id"), operation.object_id),
                expr.eq(expr.col("kind"), "checkout"),
                expr.in(expr.col("status"), ["pending", "unknown"]),
                db
                  .table("payment_checkout")
                  .project(expr.number(1))
                  .where(
                    expr.all(
                      expr.eq(expr.col("id"), operation.object_id),
                      expr.eq(expr.col("provider_checkout_id"), result.id),
                    ),
                  )
                  .exists(),
              ),
            )
            .update({ status: "succeeded", error: null, updated_at: now })
            .statement(),
        ]);
        const stored = await db
          .table("payment_checkout")
          .select("provider_checkout_id")
          .where("id", operation.object_id)
          .first<{ provider_checkout_id: string | null }>();
        if (stored?.provider_checkout_id !== result.id) throw new Error("Payment checkout provider identity mismatch");
      } catch (error) {
        const retryablePresend = manual && !providerCalled && !isWorkersPlatformLimitError(error);
        if (!retryablePresend) {
          const now = new Date().toISOString();
          const db = orm(database);
          await database.batch([
            db
              .table("payment_checkout")
              .where("id", operation.object_id)
              .where("status", "creating")
              .update({ status: "unknown", version: increment("version", 1), updated_at: now })
              .statement(),
            db
              .table("payment_operation")
              .where("object_id", operation.object_id)
              .where("kind", "checkout")
              .whereIn("status", ["pending", "unknown"])
              .update({
                status: "unknown",
                error: "Payment checkout outcome could not be confirmed",
                updated_at: now,
              })
              .statement(),
          ]);
        }
        if (isWorkersPlatformLimitError(error)) throw new Error("Payment operation exceeded resource limits");
        if (retryablePresend) throw error;
      }
      const result = await readCheckout(operation.object_id);
      if (!result) throw new Error("Payment checkout record is missing");
      return result;
    },
  });
}

function parseCheckoutClientAction(value: unknown): CheckoutClientAction {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("sdk" in value) || typeof value.sdk !== "string" ||
    !/^[a-z][a-z0-9._-]{0,63}$/.test(value.sdk) || !("data" in value) || !value.data || typeof value.data !== "object" || Array.isArray(value.data)) {
    throw new TypeError("Invalid payment client action");
  }
  let encoded: string;
  try {
    encoded = JSON.stringify(value.data, (_key, item: unknown) => {
      if (item === undefined || typeof item === "function" || typeof item === "symbol" || typeof item === "bigint" ||
        (typeof item === "number" && !Number.isFinite(item))) throw new TypeError("Invalid JSON value");
      return item;
    });
  } catch { throw new TypeError("Invalid payment client action"); }
  if (new TextEncoder().encode(encoded).length > 16 * 1024) throw new TypeError("Invalid payment client action");
  const data: unknown = JSON.parse(encoded);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new TypeError("Invalid payment client action");
  return { sdk: value.sdk, data: data as Readonly<Record<string, unknown>> };
}

function validateCheckout(input: CheckoutInput, allowedOrigins: readonly string[]) {
  if (typeof input.driver !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(input.driver)) throw new TypeError("Invalid payment driver");
  if (!input.subject || typeof input.subject !== "object" || !input.reference || typeof input.reference !== "object") throw new TypeError("Invalid payment identity");
  for (const value of [input.subject.kind, input.subject.id, input.reference.kind, input.reference.id, input.idempotencyKey]) {
    if (typeof value !== "string" || !/^[\x21-\x7e]{1,255}$/.test(value)) throw new TypeError("Invalid payment identity");
  }
  const purchase = input.purchase;
  if (!purchase || typeof purchase !== "object" || Array.isArray(purchase)) throw new TypeError("Invalid payment purchase");
  if (purchase.kind === "one_time") {
    if (Object.keys(purchase).some((key) => !["kind", "amount", "description", "lineItems"].includes(key)) || !purchase.amount || typeof purchase.amount !== "object" ||
      typeof purchase.description !== "string" || !purchase.description.trim()) throw new TypeError("Invalid payment purchase");
    assertMoney(purchase.amount);
    if (purchase.lineItems !== undefined) assertCheckoutLines(purchase.lineItems, purchase.amount);
  } else if (purchase.kind === "recurring") {
    if (Object.keys(purchase).some((key) => !["kind", "amount", "description", "interval", "trialDays"].includes(key)) || typeof purchase.description !== "string" || !purchase.description.trim() ||
      (purchase.interval !== "month" && purchase.interval !== "year") ||
      (purchase.trialDays !== undefined && (!Number.isSafeInteger(purchase.trialDays) || purchase.trialDays < 1 || purchase.trialDays > 730))) throw new TypeError("Invalid payment purchase");
    assertMoney(purchase.amount);
  } else throw new TypeError("Invalid payment purchase");
  for (const value of [input.returnUrl, input.cancelUrl]) {
    const url = new URL(value);
    if (!allowedOrigins.includes(url.origin) || url.username || url.password || !["https:", "http:"].includes(url.protocol)) {
      throw new TypeError("Invalid payment return URL");
    }
  }
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function reconcileStripeCheckout(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{
  account: string; mode: "test" | "live"; providerCheckoutId: string;
  reader: Readonly<{
    getCheckout(id: string): Promise<Readonly<Record<string, unknown>>>;
    getSubscription(id: string): Promise<Readonly<Record<string, unknown>>>;
  }>;
}>): Promise<Readonly<Record<string, unknown>>> {
  const session = await input.reader.getCheckout(input.providerCheckoutId);
  if (session.id !== input.providerCheckoutId || session.livemode !== (input.mode === "live") ||
    !session.metadata || typeof session.metadata !== "object" || !("checkout_id" in session.metadata) ||
    typeof session.metadata.checkout_id !== "string" || session.client_reference_id !== session.metadata.checkout_id ||
    !["open", "complete", "expired"].includes(String(session.status))) throw new Error("Stripe checkout is not linked to a local checkout");
  const db = orm(deps.database);
  const row = await db
    .table("payment_checkout")
    .select(
      "id",
      "provider_checkout_id",
      "purchase_snapshot",
      "amount",
      "currency",
      "return_url",
      "cancel_url",
    )
    .where("id", session.metadata.checkout_id)
    .where("driver", "stripe")
    .where("account", input.account)
    .where("mode", input.mode)
    .first<{
      id: string;
      provider_checkout_id: string | null;
      purchase_snapshot: string;
      amount: number;
      currency: string;
      return_url: string | null;
      cancel_url: string | null;
    }>();
  if (!row || (row.provider_checkout_id && row.provider_checkout_id !== input.providerCheckoutId)) throw new Error("Stripe checkout identity mismatch");
  const purchase = JSON.parse(row.purchase_snapshot) as ResolvedPurchase;
  const recurring = purchase.kind === "recurring";
  const trialTotal = recurring && Boolean(purchase.trialDays) && session.amount_total === 0;
  if (session.mode !== (recurring ? "subscription" : "payment") || session.currency !== row.currency.toLowerCase() ||
    (session.amount_total !== Number(row.amount) && !trialTotal)) throw new Error("Stripe checkout amount or currency mismatch");
  assertStripeCheckoutReturnUrls(session, row);
  let openUrl: string | null = null;
  if (session.status === "open") {
    if (typeof session.url !== "string") throw new Error("Stripe checkout URL is not available");
    let parsed: URL;
    try { parsed = new URL(session.url); } catch { throw new Error("Stripe checkout URL is invalid"); }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("Stripe checkout URL is invalid");
    openUrl = parsed.href;
  }
  await db
    .table("payment_checkout")
    .where("id", row.id)
    .whereNull("provider_checkout_id")
    .update({
      provider_checkout_id: input.providerCheckoutId,
      version: increment("version", 1),
      updated_at: new Date().toISOString(),
    })
    .run();
  const linked = await db
    .table("payment_checkout")
    .select("provider_checkout_id")
    .where("id", row.id)
    .first<{ provider_checkout_id: string | null }>();
  if (linked?.provider_checkout_id !== input.providerCheckoutId) throw new Error("Stripe checkout identity mismatch");
  if (recurring && session.status === "complete") {
    if (typeof session.subscription !== "string") throw new Error("Stripe checkout subscription is not available");
    const subscription = await reconcileStripeSubscription(deps, { account: input.account, mode: input.mode,
      providerSubscriptionId: session.subscription, reader: input.reader });
    if (subscription.checkoutId !== row.id) throw new Error("Stripe checkout subscription mismatch");
  }
  const state = session.status === "complete" ? "completed" : session.status === "expired" ? "expired" : "open";
  const now = new Date().toISOString();
  await deps.database.batch([
    db
      .table("payment_checkout")
      .where(
        expr.all(
          expr.eq(expr.col("id"), row.id),
          expr.any(
            expr.isNull(expr.col("provider_checkout_id")),
            expr.eq(expr.col("provider_checkout_id"), input.providerCheckoutId),
          ),
          expr.in(expr.col("status"), ["creating", "unknown", "open"]),
          expr.any(
            expr.ne(expr.col("status"), state),
            expr.isNull(expr.col("provider_checkout_id")),
            expr.all(
              expr.eq(state, "open"),
              expr.any(expr.isNull(expr.col("url")), expr.ne(expr.col("url"), openUrl)),
            ),
          ),
        ),
      )
      .update({
        provider_checkout_id: input.providerCheckoutId,
        status: state,
        url: expr.choose(expr.eq(state, "open"), openUrl, expr.col("url")),
        version: expr.add(expr.col("version"), expr.number(1)),
        updated_at: now,
      })
      .statement(),
    db
      .table("payment_operation")
      .where(
        expr.all(
          expr.eq(expr.col("object_id"), row.id),
          expr.eq(expr.col("kind"), "checkout"),
          expr.in(expr.col("status"), ["pending", "unknown"]),
          db
            .table("payment_checkout")
            .project(expr.number(1))
            .where(
              expr.all(
                expr.eq(expr.col("id"), row.id),
                expr.eq(expr.col("provider_checkout_id"), input.providerCheckoutId),
              ),
            )
            .exists(),
        ),
      )
      .update({ status: "succeeded", error: null, updated_at: now })
      .statement(),
  ]);
  return session;
}
