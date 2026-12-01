import { it } from "node:test";
import { withPaymentFixture } from "./integration/payment-fixture.ts";
import { exerciseWaffoSubscription } from "./integration/sql-site-waffo-subscription.ts";

it("reconciles verified Waffo trials, renewals and cancellation without inventing a payment", () => withPaymentFixture(exerciseWaffoSubscription));
