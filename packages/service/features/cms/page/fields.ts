import { readCmsTranslationStates } from "../translation-sources.ts";
import { hasRenderTranslationReader, optionalRenderTranslation, readRenderTranslationRows } from "../field/render-translations.ts";
import type { ModuleCatalogReader } from "../module/service.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import { translationRecordMatchesSource } from "../../../common/translation/service.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { mergeThemeTranslation } from "../theme/content-translation.ts";
import { overlayFixedPageFields, readFixedPageFields, type FixedPageField } from "./fixed-fields.ts";


export type FieldOwner =
  | Readonly<{ scope: "site"; ownerId: string }>
  | Readonly<{ scope: "module" | "parentModule" | "entry" | "parentEntry"; moduleId: string; ownerId: string }>;

export type FieldRow = {
  scope: FieldOwner["scope"];
  ownerId: string;
  key: string;
  fieldType: string;
  localized: boolean;
  value: JsonValue;
  source: JsonValue;
  fixed: FixedPageField;
};

export type Translated = Readonly<{
  complete: boolean;
  value(key: string): JsonValue | undefined;
}>;

export type TranslationHost = Readonly<{
  siteId: string;
  defaultLocale: string;
  supportedLocales: readonly string[];
}>;

export function uniqueOwners(owners: readonly FieldOwner[]) {
  const seen = new Set<string>();
  return owners.filter((owner) => {
    const key = `${owner.scope}\0${owner.scope === "site" ? "" : owner.moduleId}\0${owner.ownerId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function readFields(database: Database, owners: readonly FieldOwner[], cache?: Cache, loadedEntries?: ReadonlyMap<string, LoadedEntryFields>, moduleCatalog?: ModuleCatalogReader) {
  if (!owners.length) return [];
  return readFixedPageFields(database, owners, cache, loadedEntries, moduleCatalog);
}

export type LoadedEntryFields = Readonly<{ fields: Readonly<Record<string, unknown>>; sourceReady: boolean }>;

export function presentFields(fields: readonly FieldRow[]) {
  const scopes: Record<string, Record<string, JsonValue>> = {};
  for (const field of fields) {
    const scope = scopes[field.scope] ??= {};
    Object.defineProperty(scope, field.key, { value: field.value, enumerable: true, configurable: true, writable: true });
  }
  return scopes;
}

export function groupFields(fields: readonly FieldRow[]): JsonValue {
  return Object.fromEntries(fields.map(field => [field.key, field.value]));
}

export async function overlayLocalizedFields(
  database: Database,
  translation: Translation | undefined,
  host: TranslationHost,
  locale: string,
  fields: FieldRow[],
) {
  if (locale === host.defaultLocale) return true;
  return overlayFixedPageFields(database, host, locale, fields, translation);
}

export function translatedDocument(value: JsonValue | undefined, source: JsonValue | null): JsonValue | null {
  return mergeThemeTranslation(source, value);
}

export async function translatePageDocuments(
  database: Database,
  translation: Translation | undefined,
  host: TranslationHost,
  locale: string,
  keys: readonly string[],
): Promise<Translated> {
  const unique = [...new Set(keys)];
  if (locale === host.defaultLocale || !unique.length) return { complete: true, value: () => undefined };
  const result = await optionalRenderTranslation(async () => {
    if (hasRenderTranslationReader(translation)) return readRenderTranslationRows(translation, unique, locale, { readOnly: true, includeSourceValue: false });
    const [states, rows] = await Promise.all([
      readCmsTranslationStates(database, unique),
      translation && readRenderTranslationRows(translation, unique, locale, { readOnly: true, includeSourceValue: false }),
    ]);
    return unique.map((key, index) => {
      const state = states.get(key);
      return {
        intent: state ? { state: state.state, sourceChecksum: state.source_checksum } : undefined,
        translation: rows?.[index]?.translation,
      };
    });
  }, { document: true });
  if (!result) return { complete: false, value: () => undefined };
  const found = new Map<string, JsonValue>();
  let complete = true;
  for (const [index, key] of unique.entries()) {
    const state = result[index]?.intent;
    if (state?.state === "empty" || state?.state === "clearing" || state?.state === "retiring") continue;
    const item = result[index]?.translation;
    if (state?.state !== "pending" && item?.record &&
      translationRecordMatchesSource(item.record, item.source) &&
      (state?.sourceChecksum == null || item.record.sourceChecksum === state.sourceChecksum)) {
      found.set(key, item.record.value);
    } else {
      complete = false;
    }
  }
  return { complete, value: key => found.get(key) };
}
