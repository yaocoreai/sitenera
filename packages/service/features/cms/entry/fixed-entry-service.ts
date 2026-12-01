import type { Database } from "@platform/capability/contracts.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError, integer, uuid } from "../shared.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";
import { readCmsSiteLocales } from "../site/locales.ts";
import { readEntryRows } from "./entity-lookup.ts";
import { readEntryStorage } from "./entity-layout.ts";
import { writeEntityFields } from "./entity-values.ts";

export async function saveFixedEntryValues(database: Database, input: Readonly<{
  entryId: string;
  expectedRevision: number;
  values: Readonly<Record<string, unknown>>;
}>) {
  const entryId = uuid(input.entryId, "entryId");
  const expectedRevision = integer(input.expectedRevision, "expectedRevision", 1);
  await requireOperationalSite(database);
  const entry = (await readEntryRows(database, [entryId])).get(entryId) as { module_id: string; revision: number } | undefined;
  if (!entry) throw new CmsNotFoundError("CMS entry not found");
  if (Number(entry.revision) !== expectedRevision) throw new CmsConflictError("CMS entry revision conflict");
  const storage = await readEntryStorage(database, entry.module_id);
  if (!storage) throw new CmsValidationError("CMS entity table is missing");
  const site = await readCmsSiteLocales(database);
  if (!site) throw new CmsNotFoundError("CMS site not found");
  return writeEntityFields(database, storage.layout.schema, storage.layout, { entryId, expectedRevision, values: input.values, sourceLocale: site.defaultLocale });
}
