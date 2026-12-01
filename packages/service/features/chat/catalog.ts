import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { CmsNotFoundError, CmsValidationError, createCmsEntryService } from "../cms/service.ts";
import type { Translation } from "../../common/translation/contracts.ts";
import { assetIdsInValue, type ChatCatalogBinding, type ChatPlaybook } from "./playbook.ts";

export type ChatCatalogHost = Readonly<{
  database(): Promise<Database>;
  translation?(): Promise<Translation>;
}>;

const resultLimit = 6_000;

export async function readCatalogSchema(
  host: ChatCatalogHost,
  playbook: ChatPlaybook,
  siteId: string,
) {
  const database = await host.database();
  const bindings = await bindingsOnSite(database, playbook, siteId);
  const modules = [];
  for (const binding of bindings) {
    try {
      const schema = await createCmsEntryService(database).schema(binding.moduleId) as {
        module?: { name?: string };
        fields?: readonly { key?: string }[];
      };
      const names = schemaFields(schema);
      const fields = names.filter((field) => binding.fieldKeys.includes(field));
      const name = typeof schema.module?.name === "string" ? schema.module.name.trim() : "";
      modules.push({ moduleId: binding.moduleId, name, fields });
    } catch (error) {
      if (!(error instanceof CmsNotFoundError || error instanceof CmsValidationError)) throw error;
    }
  }
  return { modules };
}

export async function queryCatalog(
  host: ChatCatalogHost,
  playbook: ChatPlaybook,
  input: Readonly<{ siteId: string; locale: string; moduleId?: string; keyword?: string }>,
) {
  const database = await host.database();
  const translation = await host.translation?.().catch(() => undefined);
  const bindings = await bindingsOnSite(database, playbook, input.siteId);
  const selected = input.moduleId ? bindings.filter((binding) => binding.moduleId === input.moduleId) : bindings;
  const items = [];
  const assetIds: string[] = [];
  for (const binding of selected) {
    try {
      const entries = createCmsEntryService(database, translation ? { translation } : undefined);
      const page = await entries.query(binding.moduleId, {
        locale: input.locale,
        ...(input.keyword ? { keyword: input.keyword } : {}),
        requireActive: true,
        page: 1,
        pageSize: 5,
      });
      for (const item of page.items) {
        const record = item as { id: string; fields?: Record<string, unknown> };
        const fields = trimFields(record.fields ?? {}, binding.fieldKeys);
        assetIds.push(...assetIdsInValue(fields));
        items.push({ id: record.id, fields });
        if (JSON.stringify(items).length > resultLimit) {
          items.pop();
          return { items, assetIds: [...new Set(assetIds)] };
        }
      }
    } catch (error) {
      if (!(error instanceof CmsNotFoundError || error instanceof CmsValidationError)) throw error;
    }
  }
  return { items, assetIds: [...new Set(assetIds)] };
}

async function bindingsOnSite(database: Database, playbook: ChatPlaybook, _siteId: string) {
  if (!playbook.catalog.length) return [];
  const ids = playbook.catalog.map((binding) => binding.moduleId);
  const db = orm(database);
  const rows = await db
    .table("cms_modules")
    .select("id")
    .where("status", "active")
    .whereIn("id", ids)
    .getResult<{ id: string }>();
  const allowed = new Set(rows.results.map((row) => row.id));
  return playbook.catalog.filter((binding) => allowed.has(binding.moduleId));
}

function schemaFields(schema: { fields?: readonly { key?: string }[] }) {
  return (schema.fields ?? []).flatMap((field) => typeof field.key === "string" ? [field.key] : []);
}

function trimFields(fields: Record<string, unknown>, keys: readonly string[]) {
  const source = fields ?? {};
  const trimmed: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined) trimmed[key] = clipValue(source[key]);
  }
  return trimmed;
}

function clipValue(value: unknown): unknown {
  if (typeof value === "string") return [...value].slice(0, 500).join("");
  if (Array.isArray(value)) return value.slice(0, 8).map(clipValue);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const next: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(record).slice(0, 8)) next[key] = clipValue(nested);
    return next;
  }
  return value;
}

export type { ChatCatalogBinding };
