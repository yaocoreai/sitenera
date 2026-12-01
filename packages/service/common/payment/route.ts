import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";
import { readPaymentStatistics } from "./statistics.ts";
import { listPaymentMethods, openPublicPayment, readPublicPayment, receivePaymentWebhook, receiveZPayNotification } from "./controller.ts";
import { cancelPaymentSubscription, listPaymentDrivers, updatePaymentDriver, listPaymentCharges, listPaymentCheckouts, listPaymentNotifications, listFailedPaymentNotifications, listFailedPaymentPublications, listPaymentOperations, listPaymentRefunds, listPaymentSubscriptions, listPaymentWebhooks, retryPaymentNotification, retryPaymentPublication, testPaymentDriver } from "./admin.ts";

export default defineRouteModule("payment", {
  routes: [
    defineRoute("GET admin.payment.statistics", { handler: readPaymentStatistics }),
    defineRoute("POST public.payment.webhook", { rawBody: true, handler: receivePaymentWebhook }),
    defineRoute("GET public.payment.zpay-notify", { handler: receiveZPayNotification }),
    defineRoute("GET public.payment.methods", { handler: listPaymentMethods }),
    defineRoute("POST member.payment.checkout-open", { handler: openPublicPayment }),
    defineRoute("POST guest.payment.checkout-open", { handler: openPublicPayment }),
    defineRoute("GET member.payment.checkout-status", { handler: readPublicPayment }),
    defineRoute("GET guest.payment.checkout-status", { handler: readPublicPayment }),
    defineRoute("GET admin.payment.checkout-list", { handler: listPaymentCheckouts }),
    defineRoute("GET admin.payment.notification-list", { handler: listPaymentNotifications }),
    defineRoute("GET admin.payment.failed-notification-list", { handler: listFailedPaymentNotifications }),
    defineRoute("GET admin.payment.failed-publication-list", { handler: listFailedPaymentPublications }),
    defineRoute("POST admin.payment.notification-retry", { handler: retryPaymentNotification }),
    defineRoute("POST admin.payment.publication-retry", { handler: retryPaymentPublication }),
    defineRoute("GET admin.payment.subscription-list", { handler: listPaymentSubscriptions }),
    defineRoute("GET admin.payment.charge-list", { handler: listPaymentCharges }),
    defineRoute("GET admin.payment.refund-list", { handler: listPaymentRefunds }),
    defineRoute("GET admin.payment.operation-list", { handler: listPaymentOperations }),
    defineRoute("GET admin.payment.webhook-list", { handler: listPaymentWebhooks }),
    defineRoute("GET admin.payment.driver-list", { handler: listPaymentDrivers }),
    defineRoute("PATCH admin.payment.driver-update", { handler: updatePaymentDriver }),
    defineRoute("POST admin.payment.driver-test", { handler: testPaymentDriver }),
    defineRoute("POST admin.payment.cancel", { handler: cancelPaymentSubscription }),
  ],
});
