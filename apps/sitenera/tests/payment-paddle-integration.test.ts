import { it } from "node:test";
import { withPaymentFixture } from "./integration/payment-fixture.ts";
import { paddleWorkflow } from "./integration/sql-site-paddle-workflow.ts";

it("runs registered Paddle checkout, signed notification and a business partial refund", () => withPaymentFixture(paddleWorkflow));
