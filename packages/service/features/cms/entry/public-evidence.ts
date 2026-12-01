import type { Database } from "@platform/capability/contracts.ts";
import { orm } from "@platform/database/builder.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import { readPublicDownloadFiles, type PublicDownloadFile } from "../asset/public-ref.ts";
import type { Config } from "../../../common/config/contracts.ts";
import { errorTemplateKey } from "../contract/error-template.ts";
import { isCmsAssetRef } from "../contract/resource-ref.ts";
import { fieldPlainText } from "../field/owner-translation.ts";
import { richDocumentLists, richDocumentText } from "../field/rich-document-text.ts";
import { readSiteRecord } from "../site/document.ts";
import { parseEntityLayout } from "./entity-layout.ts";
import type { ModelField } from "./model-fields.ts";
import { decodeEntityFields } from "./entity-values.ts";
import { isModelFieldSearchable, normalizeSearchText } from "./fixed-search.ts";
import { entryListPassages, entryPassages } from "./public-search-passages.ts";
import { publicEntryModuleRows } from "./public-modules.ts";
import { publicEntrySource } from "./public-source.ts";
import { entrySearchPosition, publicEntrySearchTerm, type PublicEntrySearchTerm } from "./public-search-terms.ts";

export type PublicEntryEvidenceHost = Readonly<{
  database: Database;
  config: Config;
  publicStorageBase?: string;
}>;

const excerptLimit = 8;
const searchExcerptLength = 360;
const currentPageExcerptLength = 720;
const filesPerEntry = 4;

export async function publicEntrySourceLocale(config: Config) {
  const site = await readSiteRecord(config);
  return site?.value.status === "active" ? site.value.defaultLocale.toLowerCase() : undefined;
}

export async function publicEntryModels(database: Database, scope: { id?: string; key?: string }) {
  const query = publicEntryModuleRows(database, "id, key, name, type, fixed_schema_json");
  const scoped = scope.id ? query.whereRaw("id=?", scope.id) : scope.key ? query.whereRaw("key=?", scope.key) : query;
  const { results } = await scoped.getResult<{ id: string; key: string; name: string; type: string; fixed_schema_json: string }>();
  return results.map(row => {
    const layout = parseEntityLayout(row.fixed_schema_json, row.key);
    const fields = layout.fields.filter(({ field }) => field.definition.visibility !== "private");
    const search = fields.filter(({ field }) => isModelFieldSearchable(field));
    const title = fields.find(({ field }) => field.definition.summary === "title")
      ?? fields.find(({ field }) => field.definition.displayName === true)
      ?? fields.find(({ field }) => field.key === "title");
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      layout,
      title,
      text: fields.filter(column => search.includes(column) || column === title || column.field.key === "description"),
      search,
      files: fields.filter(({ field }) => field.type === "file" || field.type === "files"),
    };
  });
}

export type PublicEntryModel = Awaited<ReturnType<typeof publicEntryModels>>[number];
export type PublicEntryCandidate = Readonly<{ model: PublicEntryModel; id: string }>;
type EvidenceRow = Readonly<{ id: string; path: string | null }> & Record<string, unknown>;

export function publicEntryRows(database: Database, model: PublicEntryModel, columns: string, ...bindings: unknown[]) {
  const query = orm(database)
    .table(fromExpression(`${identify(model.layout.table)} e`))
    .selectRaw(columns, ...bindings)
    .joinRaw("join cms_modules m on m.id=e.module_id and m.status='active' and m.visibility='public'")
    .whereRaw("e.module_id=? and e.status='active'", model.id);
  return model.type === "page"
    ? query.joinRaw("join cms_pages p on p.id=e.page_id and p.module_id=e.module_id and p.status='active' and p.template_key<>?", errorTemplateKey)
    : query;
}

export async function readPublicEntryEvidence(
  host: PublicEntryEvidenceHost,
  input: Readonly<{ moduleId: string; entryId: string; keyword?: string; focus?: readonly string[]; includeFiles?: boolean }>,
) {
  const [locale, [model]] = await Promise.all([
    publicEntrySourceLocale(host.config),
    publicEntryModels(host.database, { id: input.moduleId }),
  ]);
  if (!locale || !model) return null;
  const keyword = normalizeSearchText(input.keyword ?? "");
  const focus = input.focus?.map(normalizeSearchText).filter(Boolean);
  const [item] = await presentPublicEntryEvidence(host, [{ model, id: input.entryId }],
    keyword ? [publicEntrySearchTerm(keyword, locale)] : [], input.includeFiles === true, { focus, excerptLength: currentPageExcerptLength });
  return item ? { ...item, locale } : null;
}

export async function presentPublicEntryEvidence(
  host: PublicEntryEvidenceHost,
  candidates: readonly PublicEntryCandidate[],
  terms: readonly PublicEntrySearchTerm[],
  includeFiles: boolean,
  { focus = [], excerptLength = searchExcerptLength }: { focus?: readonly string[]; excerptLength?: number } = {},
) {
  if (!candidates.length) return [];
  const groups = new Map<PublicEntryModel, string[]>();
  for (const { model, id } of candidates) {
    const ids = groups.get(model) ?? [];
    ids.push(id);
    groups.set(model, ids);
  }
  const lookups = [...groups].map(([model, ids]) => {
    const fields = [...model.text, ...(includeFiles ? model.files : [])];
    const path = model.type === "page" ? "p.route_path" : "null";
    const columns = ["e.id", `${path} as path`, ...fields.map(({ column }) => `e.${identify(column)}`)];
    return publicEntryRows(host.database, model, columns.join(", "))
      .whereRaw(`e.id in (${ids.map(() => "?").join(",")})`, ...ids)
      .statement();
  });
  const batches = await host.database.batch(lookups);
  const rows = new Map([...groups.keys()].map((model, index) => [
    model,
    new Map(((batches[index]?.results ?? []) as readonly EvidenceRow[]).map(row => [row.id, row])),
  ]));
  const evidence = candidates.flatMap(({ model, id }) => {
    const row = rows.get(model)?.get(id);
    return row ? [entryEvidence(model, row, terms, includeFiles, focus, excerptLength)] : [];
  });
  const files = await selectPublicFiles(host, evidence.map(item => item.fileIds));
  return evidence.map(({ fileIds, ...item }, index) => ({ ...item, files: files[index]! }));
}

async function selectPublicFiles(host: PublicEntryEvidenceHost, groups: readonly (readonly string[])[]) {
  const selections = groups.map(ids => ({ ids, files: [] as PublicDownloadFile[] }));
  const resolved = new Map<string, PublicDownloadFile | undefined>();
  for (let offset = 0; ; offset += filesPerEntry) {
    const active = selections.filter(group => group.files.length < filesPerEntry && offset < group.ids.length);
    if (!active.length) break;
    const chunks = active.map(group => group.ids.slice(offset, offset + filesPerEntry));
    const unknown = [...new Set(chunks.flat())].filter(id => !resolved.has(id));
    if (unknown.length) {
      const found = await readPublicDownloadFiles(host.database, unknown, host.publicStorageBase);
      for (const id of unknown) resolved.set(id, found.get(id));
    }
    for (const [index, group] of active.entries()) {
      for (const id of chunks[index]!) {
        const file = resolved.get(id);
        if (file) group.files.push(file);
        if (group.files.length === filesPerEntry) break;
      }
    }
  }
  return selections.map(group => group.files);
}

function entryEvidence(model: PublicEntryModel, row: EvidenceRow, terms: readonly PublicEntrySearchTerm[], includeFiles: boolean, focus: readonly string[], excerptLength: number) {
  const values = decodeEntityFields(model.layout, row);
  const titleField = model.title?.field;
  const title = titleField ? plainText(titleField, values[titleField.key]).slice(0, 200) : "";
  const passages = model.text.flatMap(({ field }) => {
    if (field === titleField) return [];
    const text = plainText(field, values[field.key]);
    if (!text) return [];
    const lists = field.type === "rich" && focus.length
      ? entryListPassages(richDocumentLists(values[field.key]), terms, focus)
      : [];
    const passages = lists.length ? lists : entryPassages(text, terms, focus, excerptLength).map(passage => ({ ...passage, kind: "excerpt" as const }));
    return passages.map(passage => ({ ...passage, field: field.key }));
  }).sort((left, right) => Number(right.kind === "list") - Number(left.kind === "list") || Number(right.focused) - Number(left.focused) || right.score - left.score
    || Number(right.field === "description") - Number(left.field === "description"));
  const primary = terms[0];
  const hasPrimaryList = primary && passages.some(passage => passage.kind === "list"
    && entrySearchPosition(passage.text.toLowerCase(), primary) >= 0);
  const excerpts = (hasPrimaryList ? passages.filter(passage => passage.focused) : passages).slice(0, excerptLimit);
  const focusedExcerpts = excerpts.filter(excerpt => excerpt.focused);
  const matchedFocusTerms = focus.length ? terms.flatMap(term => focusedExcerpts.some(excerpt =>
    entrySearchPosition(excerpt.text.toLowerCase(), term) >= 0) ? [term.text] : []) : [];
  const fileIds = includeFiles ? [...new Set(model.files.flatMap(({ field }) => {
    const value = values[field.key];
    return (Array.isArray(value) ? value : [value]).flatMap(ref => isCmsAssetRef(ref) && ref.reference === "asset.file" ? [ref.id] : []);
  }))] : [];
  return {
    id: row.id,
    moduleId: model.id,
    moduleKey: model.layout.moduleKey,
    moduleName: model.name,
    path: row.path,
    title,
    source: publicEntrySource(title, row.path),
    excerpts: excerpts.map(({ field, text, kind }) => ({ field, text, kind })),
    ...(focus.length ? { matchedFocusTerms } : {}),
    fileIds,
  };
}

function plainText(field: ModelField, value: unknown) {
  if (value == null) return "";
  const richText = field.type === "rich" ? richDocumentText(value) : "";
  return richText || fieldPlainText(field.type, value).replace(/\s+/gu, " ").trim();
}

export function identify(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}
