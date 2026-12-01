import { it } from "node:test";
import { withPaymentFixture } from "./integration/payment-fixture.ts";
import { zpayWorkflow } from "./integration/sql-site-zpay-workflow.ts";

it("runs a ZPAY checkout, GET webhook, charge, full refund and missed-notification recovery through the payment contract", () => withPaymentFixture(zpayWorkflow));
