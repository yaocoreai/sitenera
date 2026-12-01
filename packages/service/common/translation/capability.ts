import type { BaseAppContext } from "../app/context.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Translation } from "./contracts.ts";

type TranslationHost = BaseAppContext & {
  cache(): Promise<Cache>;
  database(): Promise<Database>;
  queue(): Promise<import("../queue/model/contracts.ts").Queue>;
};

export async function createTranslation(app: BaseAppContext): Promise<Translation> {
  const host = app as TranslationHost;
  const { createTranslationService } = await import("./service.ts");
  return createTranslationService({
    cache: await host.cache(),
    database: await host.database(),
    queue: {
      async prepareRecordEffects() { await host.queue(); },
      async enqueue(input) { return (await host.queue()).enqueue(input); },
    },
  });
}
