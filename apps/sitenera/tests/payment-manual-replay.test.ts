import { it } from "node:test";
import { withPaymentFixture } from "./integration/payment-fixture.ts";
import { exerciseManualCheckout, exerciseManualAdjustments } from "./integration/sql-site-manual-payment.ts";

it("never sends a non-idempotent checkout twice after a concurrent call or unknown outcome", () => withPaymentFixture(exerciseManualCheckout));

it("does not repeat non-idempotent refunds or cancellations and can confirm a cancellation by reading provider state", () => withPaymentFixture(exerciseManualAdjustments));
