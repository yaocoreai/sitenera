import { it } from "node:test";
import { withPaymentFixture } from "./integration/payment-fixture.ts";
import { paypalWorkflow, paypalWorkflowTrial } from "./integration/sql-site-paypal-workflow.ts";

it("runs PayPal checkout, verified HTTP notification, capture and business refund through the registered payment service", () => withPaymentFixture(paypalWorkflow));

it("runs a free trial, recurring sale webhook, business refund and cancellation through the registered PayPal service", () => withPaymentFixture(paypalWorkflowTrial));
