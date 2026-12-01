import { md5 } from "@noble/hashes/legacy.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { PaymentWebhookRejected } from "../driver-capabilities.ts";

export function signZPayParameters(parameters: Readonly<Record<string, string>>, key: string): string {
  if (!key || /[\r\n]/.test(key)) throw new TypeError("Invalid ZPAY key");
  const keys = Object.keys(parameters).filter((name) => name !== "sign" && name !== "sign_type" && parameters[name] !== "");
  if (keys.some((name) => !/^[A-Za-z0-9_]+$/.test(name) || typeof parameters[name] !== "string")) throw new TypeError("Invalid ZPAY parameters");
  keys.sort();
  return bytesToHex(md5(new TextEncoder().encode(`${keys.map((name) => `${name}=${parameters[name]}`).join("&")}${key}`)));
}

export function verifyZPayNotification(query: URLSearchParams, key: string): Readonly<Record<string, string>> {
  const values: Record<string, string> = Object.create(null);
  for (const [name, value] of query) {
    if (Object.hasOwn(values, name)) throw new PaymentWebhookRejected("Duplicate ZPAY notification parameter");
    values[name] = value;
  }
  if (values.sign_type !== "MD5" || !/^[a-f0-9]{32}$/.test(values.sign ?? "")) throw new PaymentWebhookRejected("Invalid ZPAY signature");
  let expected: string;
  try { expected = signZPayParameters(values, key); } catch { throw new PaymentWebhookRejected("Invalid ZPAY notification"); }
  let mismatch = 0;
  for (let i = 0; i < expected.length; i += 1) mismatch |= expected.charCodeAt(i) ^ values.sign!.charCodeAt(i);
  if (mismatch !== 0) throw new PaymentWebhookRejected("Invalid ZPAY signature");
  if (!values.pid || !values.out_trade_no || !values.trade_no || !values.money || !values.type || !values.trade_status) throw new PaymentWebhookRejected("Invalid ZPAY notification");
  return values;
}
