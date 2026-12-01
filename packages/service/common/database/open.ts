import type { ServiceDeployment } from "../app/context.ts";
import type { Database, NamedDatabases } from "@platform/capability/contracts.ts";
import { observeDatabase } from "./observability.ts";

export async function openServiceDatabase(
  deployment: ServiceDeployment,
  environment: Readonly<Record<string, unknown>>,
): Promise<{ database: Database; named: NamedDatabases }> {
  const { openDatabase } = await import("@platform/database/index.ts");
  const opened = await openDatabase(deployment, environment);
  const observed = new Map<string, { raw: Database; wrapped: Database }>();
  return {
    database: observeDatabase(opened.database),
    named: {
      names: opened.databases.names,
      get(name) {
        const database = opened.databases.get(name);
        const existing = observed.get(name);
        if (existing?.raw === database) return existing.wrapped;
        const wrapped = observeDatabase(database);
        const close = wrapped.close?.bind(wrapped);
        if (close) {
          wrapped.close = async () => {
            if (observed.get(name)?.raw === database) observed.delete(name);
            opened.databases.drop?.(name);
            await close();
          };
        }
        observed.set(name, { raw: database, wrapped });
        return wrapped;
      },
      close: () => opened.databases.close(),
      drop: (name) => opened.databases.drop?.(name),
    },
  };
}
