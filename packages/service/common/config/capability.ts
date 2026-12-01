import type { BaseAppContext } from "../app/context.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "./contracts.ts";

type ConfigHost = BaseAppContext & {
  cache(): Promise<Cache>;
  database(): Promise<Database>;
};

export async function createConfig(app: BaseAppContext): Promise<Config> {
  const host = app as ConfigHost;
  const { createConfigService } = await import("./service.ts");
  return createConfigService({
    cache: await host.cache(),
    database: await host.database(),
  });
}
