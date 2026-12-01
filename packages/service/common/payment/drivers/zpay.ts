import type { CheckoutExpectation } from "../checkout.ts";
import type { RefundExpectation } from "../refund.ts";
import type { PaymentSourceSettings } from "../registry.ts";
import { isWorkersPlatformLimitError } from "../../queue/service.ts";
import { signZPayParameters } from "./zpay-signature.ts";

const origin = "https://zpayz.cn";

function parseZPayResponse(body: string): unknown {
  const parse = JSON.parse as (text: string, reviver: (key: string, value: unknown, context?: { source?: string }) => unknown) => unknown;
  return parse(body, (key, value, context) => {
    if (!["pid", "out_trade_no", "trade_no"].includes(key) || typeof value !== "number") return value;
    if (context?.source && /^(0|[1-9]\d*)$/.test(context.source)) return context.source;
    if (Number.isSafeInteger(value) && value >= 0) return String(value);
    throw new Error("Invalid ZPAY numeric identity");
  });
}

function zpayAmount(amount: number) {
  if (!Number.isSafeInteger(amount) || amount < 1) throw new TypeError("Invalid ZPAY amount");
  const digits = String(amount).padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export function createZPayDriver(settings: PaymentSourceSettings, options: Readonly<{ fetch?: typeof fetch; timeoutMs?: number }> = {}) {
  const channel = settings.options?.channel;
  const webhookOrigin = settings.options?.webhookOrigin;
  if (settings.mode !== "live" || (channel !== "alipay" && channel !== "wxpay") || typeof webhookOrigin !== "string") throw new TypeError("Invalid ZPAY settings");
  const timeout = options.timeoutMs ?? 2500;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120000) throw new TypeError("Invalid ZPAY timeout");
  async function request(action: "balance" | "order", extra: Readonly<Record<string, string>> = {}) {
    const query = new URLSearchParams({ act: action, pid: settings.accountId, key: settings.apiKey, ...extra });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await (options.fetch ?? fetch)(`${origin}/api.php?${query}`, { method: "GET", redirect: "error", cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("ZPAY request failed");
      const data = parseZPayResponse(await response.text());
      if (!data || typeof data !== "object" || Array.isArray(data) || Number((data as Record<string, unknown>).code) !== 1) throw new Error("ZPAY request failed");
      return data as Readonly<Record<string, unknown>>;
    } catch (error) { throw new Error(isWorkersPlatformLimitError(error) ? "Payment operation exceeded resource limits" : "ZPAY request failed"); }
    finally { clearTimeout(timer); }
  }
  function returnUrl(raw: string) {
    const url = new URL(raw);
    url.searchParams.delete("payment_checkout");
    if (url.search || url.hash) throw new TypeError("ZPAY return URL cannot contain query parameters or a fragment");
    return url.toString();
  }
  return Object.freeze({
    async getAccount() { await request("balance"); return { id: settings.accountId }; },
    async getOrder(checkoutId: string) {
      if (!/^[1-9]\d{0,31}$/.test(checkoutId)) throw new TypeError("Invalid ZPAY order ID");
      return request("order", { out_trade_no: checkoutId });
    },
    async createRefund(input: Readonly<{ chargeId: string; amount: number; currency: string; refundId: string }>) {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.chargeId) || !input.refundId || input.currency !== "CNY") throw new TypeError("Invalid ZPAY refund");
      const money = zpayAmount(input.amount);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        const response = await (options.fetch ?? fetch)(`${origin}/api.php?act=refund`, { method: "POST", redirect: "error", signal: controller.signal,
          headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ pid: settings.accountId, key: settings.apiKey, trade_no: input.chargeId, money }) });
        if (!response.ok) throw new Error("ZPAY refund request failed");
        const data: unknown = await response.json();
        if (!data || typeof data !== "object" || Array.isArray(data) || Number((data as Record<string, unknown>).code) !== 1) throw new Error("ZPAY refund request failed");
        return { confirmed: true, chargeId: input.chargeId, amount: input.amount, currency: input.currency };
      } catch (error) { throw new Error(isWorkersPlatformLimitError(error) ? "Payment operation exceeded resource limits" : "ZPAY refund request failed"); }
      finally { clearTimeout(timer); }
    },
    normalizeRefund(result: Readonly<Record<string, unknown>>, expected: RefundExpectation) {
      if (expected.mode !== "live" || result.confirmed !== true || result.chargeId !== expected.chargeId || result.amount !== expected.amount || result.currency !== expected.currency) throw new Error("Invalid ZPAY refund response");
      return { id: null, status: "succeeded" as const };
    },
    async createCheckout(input: Readonly<{ checkoutId: string; successUrl: string; kind: "one_time" | "recurring"; price: Readonly<{ amount: { amount: number; currency: string }; description: string }> }>) {
      if (!/^[1-9]\d{0,31}$/.test(input.checkoutId) || input.kind !== "one_time" || input.price.amount.currency !== "CNY" ||
        !Number.isSafeInteger(input.price.amount.amount) || input.price.amount.amount < 1 || !input.price.description.trim() || input.price.description.length > 100) throw new TypeError("Invalid ZPAY checkout");
      const fields = { pid: settings.accountId, type: channel, out_trade_no: input.checkoutId, notify_url: `${webhookOrigin}/_/public/payment/zpay-notify`,
        return_url: returnUrl(input.successUrl), name: input.price.description, money: zpayAmount(input.price.amount.amount) };
      const url = new URL(`${origin}/submit.php`);
      url.search = new URLSearchParams({ ...fields, sign: signZPayParameters(fields, settings.apiKey), sign_type: "MD5" }).toString();
      return { id: input.checkoutId, url: url.toString() };
    },
    normalizeCheckout(result: Readonly<Record<string, unknown>>, expected: CheckoutExpectation) {
      if (expected.mode !== "live" || expected.kind !== "one_time" || typeof result.id !== "string" || result.id !== expected.checkoutId || typeof result.url !== "string") throw new Error("Invalid ZPAY checkout response");
      let url: URL;
      try { url = new URL(result.url); } catch { throw new Error("Invalid ZPAY checkout response"); }
      const fields: Record<string, string> = Object.create(null);
      for (const [name, value] of url.searchParams) {
        if (Object.hasOwn(fields, name)) throw new Error("Invalid ZPAY checkout response");
        fields[name] = value;
      }
      if (url.origin !== origin || url.pathname !== "/submit.php" || url.username || url.password || url.hash ||
        fields.pid !== settings.accountId || fields.type !== channel || fields.out_trade_no !== expected.checkoutId ||
        fields.notify_url !== `${webhookOrigin}/_/public/payment/zpay-notify` || fields.return_url !== returnUrl(expected.successUrl) ||
        expected.amount.currency !== "CNY" || fields.money !== zpayAmount(expected.amount.amount) || fields.sign_type !== "MD5" ||
        fields.sign !== signZPayParameters(fields, settings.apiKey)) throw new Error("Invalid ZPAY checkout response");
      return { id: result.id, url: url.toString() };
    },
  });
}
