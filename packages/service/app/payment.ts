import { definePaymentRegistry } from "../common/payment/registry.ts";
import { creemPaymentDriver } from "../common/payment/drivers/creem-driver.ts";
import { paddlePaymentDriver } from "../common/payment/drivers/paddle-driver.ts";
import { paypalPaymentDriver } from "../common/payment/drivers/paypal-driver.ts";
import { stripePaymentDriver } from "../common/payment/drivers/stripe-driver.ts";
import { waffoPaymentDriver } from "../common/payment/drivers/waffo-driver.ts";
import { zpayPaymentDriver } from "../common/payment/drivers/zpay-driver.ts";

export const appPayment = definePaymentRegistry({
  drivers: [
    stripePaymentDriver,
    paypalPaymentDriver,
    creemPaymentDriver,
    paddlePaymentDriver,
    waffoPaymentDriver,
    zpayPaymentDriver,
  ],
});
