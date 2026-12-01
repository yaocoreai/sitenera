import type { BaseAppContext } from "../app/context.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Enums } from "./contracts.ts";

export async function createEnums(app: BaseAppContext): Promise<Enums> {
  const host = app as BaseAppContext & {
    cache(): Promise<Cache>;
    database(): Promise<Database>;
  };
  const { createEnumsService } = await import("./service.ts");
  return createEnumsService({
    cache: await host.cache(),
    database: await host.database(),
  });
}
