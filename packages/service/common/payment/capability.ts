import type { BaseAppContext } from "../app/context.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../config/contracts.ts";
import type { Queue } from "../queue/model/contracts.ts";
import type { Payment } from "./contracts.ts";
import type { definePaymentRegistry } from "./registry.ts";

type PaymentHost = BaseAppContext & { database(): Promise<Database>; config(): Promise<Config>; queue(): Promise<Queue> };

export async function createPayment(app: BaseAppContext, registry: ReturnType<typeof definePaymentRegistry>): Promise<Payment> {
  const host = app as PaymentHost;
  const [database, config, queue, { createPaymentService }] = await Promise.all([
    host.database(), host.config(), host.queue(), import("./service.ts"),
  ]);
  return createPaymentService({ app, database, config, queue, registry, allowedOrigins: app.configuration.allowedOrigins });
}
