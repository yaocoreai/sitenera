import { it } from "node:test";
import { withPaymentFixture } from "./integration/payment-fixture.ts";
import { exerciseStripeWebhookRace } from "./integration/sql-site-subscription-webhook-race.ts";

it("retries concurrent checkout and subscription webhooks without duplicating a business event", () => withPaymentFixture(exerciseStripeWebhookRace));
