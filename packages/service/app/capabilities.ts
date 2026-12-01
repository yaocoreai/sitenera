import type { AppCapabilityMethods, BaseAppContext } from "../common/app/context.ts";
import { registerAppCapabilities, resetAppCapabilities } from "../common/app/registry.ts";
import {
  defineCapabilities,
  defineCapability,
  type CapabilityMethodsFrom,
} from "../common/capability/index.ts";

export const appCapabilities = defineCapabilities([
  defineCapability("database", async (app) => {
    const { createDatabase } = await import("../common/database/capability.ts");
    return createDatabase(app);
  }),
  defineCapability("cache", async (app) => {
    const { createCache } = await import("../common/cache/capability.ts");
    return createCache(app);
  }),
  defineCapability("coordination", async (app) => {
    const { createCoordination } = await import("../common/coordination/capability.ts");
    return createCoordination(app);
  }),
  defineCapability("geo", async (app) => {
    const { createGeo } = await import("../common/geo/capability.ts");
    return createGeo(app);
  }),
  defineCapability("bot", async (app) => {
    const { createBot } = await import("../common/bot/capability.ts");
    return createBot(app);
  }),
  defineCapability("crypto", async (app) => {
    const { createCrypto } = await import("../common/crypto/capability.ts");
    return createCrypto(app);
  }),
  defineCapability("auth", async (app) => {
    const { createAuth } = await import("../common/auth/capability.ts");
    return createAuth(app);
  }),
  defineCapability("config", async (app) => {
    const { createConfig } = await import("../common/config/capability.ts");
    return createConfig(app);
  }),
  defineCapability("email", async (app) => {
    const { createEmail } = await import("../common/email/capability.ts");
    return createEmail(app);
  }),
  defineCapability("challenge", async (app) => {
    const { createChallenge } = await import("../common/challenge/capability.ts");
    return createChallenge(app);
  }),
  defineCapability("enum", async (app) => {
    const { createEnums } = await import("../common/enum/capability.ts");
    return createEnums(app);
  }),
  defineCapability("translation", async (app) => {
    const { createTranslation } = await import("../common/translation/capability.ts");
    return createTranslation(app);
  }),
  defineCapability("queue", async (app) => {
    const { createQueue } = await import("../common/queue/capability.ts");
    return createQueue(app);
  }),
  defineCapability("jobPublisher", async (app: BaseAppContext & Pick<AppCapabilityMethods, "database">) => {
    const { openJobPublisher } = await import("../common/queue/job/publisher.ts");
    return openJobPublisher(app);
  }),
  defineCapability("event", async (app) => {
    const { createEvent } = await import("../common/event/capability.ts");
    return createEvent(app);
  }),
  defineCapability("schedule", async (app) => {
    const { createSchedule } = await import("../common/schedule/capability.ts");
    return createSchedule(app);
  }),
  defineCapability("storage", async (app) => {
    const { createStorage } = await import("../common/storage/capability.ts");
    return createStorage(app);
  }),
  defineCapability("telemetry", async (app) => {
    const { createTelemetry } = await import("../common/telemetry/capability.ts");
    return createTelemetry(app);
  }),
  defineCapability("ai", async (app) => {
    const { createAI } = await import("../common/ai/capability.ts");
    const { appAI } = await import("./ai.ts");
    return createAI(app, appAI);
  }),
  defineCapability("payment", async (app) => {
    const { createPayment } = await import("../common/payment/capability.ts");
    const { appPayment } = await import("./payment.ts");
    return createPayment(app, appPayment);
  }),
]);

resetAppCapabilities();
registerAppCapabilities(appCapabilities);

type Exact<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Assert<T extends true> = T;
type _CapabilityPortMatchesRegisteredFactories = Assert<
  Exact<CapabilityMethodsFrom<typeof appCapabilities>, AppCapabilityMethods>
>;
