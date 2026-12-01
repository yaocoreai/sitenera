import assert from "node:assert/strict";
import { it } from "node:test";
import { formatPaymentMoney } from "../src/features/internal/payment/lib/money.ts";

it("formats minor currency units exactly up to the safe integer limit", () => {
  assert.equal(formatPaymentMoney(Number.MAX_SAFE_INTEGER, "USD", "en-US"), "$90,071,992,547,409.91");
  assert.equal(formatPaymentMoney(1, "USD", "en-US"), "$0.01");
  assert.equal(formatPaymentMoney(100, "USD", "en-US"), "$1.00");
  assert.equal(formatPaymentMoney(100, "CNY", "zh-CN"), "¥1.00");
  assert.equal(formatPaymentMoney(0, "USD", "en-US"), "$0.00");
  assert.equal(formatPaymentMoney(1234, "JPY", "en-US"), "¥1,234.00");
  assert.equal(formatPaymentMoney(1234, "BHD", "en-US"), "BHD\u00a01.23");
  assert.equal(formatPaymentMoney(1235, "BHD", "en-US"), "BHD\u00a01.24");
  assert.equal(formatPaymentMoney(100, "USD", "en-US", "JPY"), "$100.00");
  assert.equal(formatPaymentMoney(1234, "USD", "de-DE"), "12,34\u00a0$");
  assert.match(formatPaymentMoney(1, "USD", "ar-EG"), /٠٫٠١/);
  for (const value of [null, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) assert.equal(formatPaymentMoney(value, "USD", "en-US"), "—");
});
