import { it } from "node:test";
import { withPaymentFixture } from "./integration/payment-fixture.ts";
import { creemWorkflow, creemWorkflowTrial } from "./integration/sql-site-creem-workflow.ts";

it("runs a Creem payment and asynchronous full refund through the payment service and HTTP webhook", () => withPaymentFixture(creemWorkflow));

it("starts a Creem free trial and records a later renewal once", () => withPaymentFixture(creemWorkflowTrial));
