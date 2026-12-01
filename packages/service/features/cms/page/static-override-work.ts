import type { Cache, Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { paginationPath } from "@platform/http/pagination-url.ts";
import { isStaleConfigError, readConfigPrefixPage } from "../../../common/config/service.ts";
import { cmsConfigFrom } from "../site/document.ts";

const prefix = "cms.site.static-override-work.";
const cursorKey = "static-override-work:cursor";
const batchSize = 12;

export type StaticOverrideScope = Readonly<{ path: string; host?: string | null; domainId?: string | null }>;
export type StaticOverrideWork = Readonly<{ key: string; catalog: "files" | "redirects"; scopes: readonly StaticOverrideScope[] }>;

export async function writeStaticOverrideMutation(database: Database, mutation: DatabaseStatement,
  configured: ReadonlySet<string> | undefined, catalog: StaticOverrideWork["catalog"], scopes: readonly StaticOverrideScope[]) {
  const covered = configured && (configured.has("*") || scopes.some(({ path }) => {
    const base = paginationPath(path)?.base;
    return configured.has(path) || (base !== undefined && configured.has(base));
  }));
  if (!covered) return { result: await mutation.run() };
  const key = prefix + crypto.randomUUID();
  const work = { key, catalog, scopes } as const;
  const plan = await cmsConfigFrom(database).prepareSet(key, {
    value: { catalog, scopes: scopes.map(scope => ({ path: scope.path, host: scope.host ?? null, domainId: scope.domainId ?? null })) },
  });
  const [result, ...saved] = await database.batch([mutation, ...plan.statements]);
  await plan.complete(saved);
  if (!result) throw new Error("Static route mutation result is missing");
  return { result, staticOverrideWork: work };
}

export async function completeStaticOverrideWork(database: Database, work: StaticOverrideWork) {
  const config = cmsConfigFrom(database);
  try {
    const plan = await config.prepareDelete(work.key, undefined, 1);
    await plan.complete(await database.batch(plan.statements));
  } catch (error) {
    if (!isStaleConfigError(error)) throw error;
  }
}

export async function reconcileStaticOverrideWork(database: Database, cache: Cache, apply: (work: StaticOverrideWork) => Promise<void>) {
  const cursor = await cache.get(cursorKey);
  const afterKey = cursor?.startsWith(prefix) ? cursor : undefined;
  const pending = await readConfigPrefixPage(database, prefix, batchSize + 1, afterKey);
  const rows = pending.slice(0, batchSize);
  const failures: unknown[] = [];
  for (const record of rows) {
    const value = record.value as Omit<StaticOverrideWork, "key">;
    const work = { key: record.key, ...value };
    try {
      await apply(work);
      await completeStaticOverrideWork(database, work);
    } catch (error) {
      failures.push(error);
    }
  }
  if (pending.length > batchSize) await cache.put(cursorKey, rows.at(-1)!.key, { expirationTtl: 86_400 });
  else if (afterKey) await cache.delete(cursorKey);
  if (failures.length) throw new AggregateError(failures, "Static route publication is pending");
}
