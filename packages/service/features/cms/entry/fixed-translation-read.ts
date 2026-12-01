import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { hasRenderTranslationReader, optionalRenderTranslation, readRenderTranslations } from "../field/render-translations.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { translationRecordMatchesSource } from "../../../common/translation/service.ts";
import type { Translation, TranslationRecord, TranslationSourceRecord } from "../../../common/translation/contracts.ts";
import { canonicalOwnerTranslation, ownerTranslationKey } from "../field/owner-translation.ts";
import { hasTranslationText } from "../field/rich-translation.ts";
import { decodeFixedValue } from "./fixed-codec.ts";
import type { ModelFields } from "./model-fields.ts";
import { fixedTranslationColumns, fixedTranslationSource, projectFixedTranslationSource } from "./fixed-translation.ts";
import { CmsValidationError } from "../shared.ts";

export type FixedTranslationState = Readonly<{ stale: boolean; complete: boolean; usable: boolean }>;

export async function readFixedTranslations(
  translation: Translation | undefined,
  schema: ModelFields,
  ownerType: "site" | "siteModule" | "siteModuleEntry",
  fields: ReadonlyMap<string, Record<string, unknown>>,
  locale: string,
  options: Readonly<{
    partialSource?: boolean;
    publicOnly?: boolean;
    sourceReady?: ReadonlyMap<string, boolean>;
    acceptOverlay?: (id: string, value: Readonly<Record<string, unknown>>) => boolean;
  }> = {},
) {
  const items = new Map<string, Record<string, unknown>>();
  const states = new Map<string, FixedTranslationState>();
  const definitions = new Map(schema.fields.map((field) => [field.key, field]));
  const required = [...fields].map(([id, value]) => {
    const source = options.publicOnly ? projectFixedTranslationSource(schema, value) : fixedTranslationSource(schema, value);
    const keys = Object.keys(source).filter(key => !options.publicOnly ||
      (definitions.get(key)?.definition.visibility !== "private" && hasTranslationText(source[key]!)));
    return { id, value, source, keys };
  });
  const pending = required.filter((item) => item.keys.length > 0);
  const keys = pending.map((item) => ownerTranslationKey(ownerType, item.id));
  const sourceChecksums = options.publicOnly && !options.partialSource && hasRenderTranslationReader(translation)
    ? new Map(pending.flatMap((item, index) => options.sourceReady?.get(item.id) === false ? [] :
      [[keys[index]!, sourceChecksum(canonicalOwnerTranslation(item.source))] as const])) : undefined;
  const records = translation && keys.length
    ? options.publicOnly
      ? await optionalRenderTranslation(() => readRenderTranslations(translation, keys, locale, { readOnly: true, sourceChecksums }), { document: true }) ?? []
      : await readCurrentTranslations(translation, keys, pending.map((item) => item.source), locale, options.partialSource === true)
    : [];
  const byId = new Map(pending.map((item, index) => [item.id, { current: records[index], checksum: sourceChecksums?.get(keys[index]!) }]));
  for (const item of required) {
    const { keys } = item;
    if (!keys.length) {
      items.set(item.id, item.value);
      states.set(item.id, { stale: false, complete: true, usable: true });
      continue;
    }
    const { current, checksum } = byId.get(item.id)!;
    const registered = current?.source.source;
    const comparable = options.partialSource && registered && typeof registered === "object" && !Array.isArray(registered)
      ? Object.fromEntries(Object.keys(item.source).filter((key) => Object.hasOwn(registered, key)).map((key) => [key, (registered as Record<string, JsonValue>)[key]])) : registered;
    const sourceMatches = current && options.sourceReady?.get(item.id) !== false && comparable !== undefined &&
      (comparable === null ? checksum === current.source.checksum : sameTranslationSource(comparable, item.source));
    const record = current?.record;
    const translated = record?.value;
    let usable = Boolean(sourceMatches && record && translationRecordMatchesSource(record, current.source) && translated && typeof translated === "object" && !Array.isArray(translated));
    const document = usable ? translated as Record<string, JsonValue> : {};
    let overlay: Record<string, unknown> = {};
    if (usable) {
      try {
        const selected = options.publicOnly
          ? Object.fromEntries(keys.filter(key => Object.hasOwn(document, key)).map(key => [key, document[key]!]))
          : document;
        const columns = fixedTranslationColumns(schema, item.value, selected);
        overlay = Object.fromEntries(Object.entries(columns).map(([key, value]) => [key, decodeFixedValue(definitions.get(key)!, value)]));
        if (options.acceptOverlay && !options.acceptOverlay(item.id, { ...item.value, ...overlay })) usable = false;
      } catch (error) {
        if (!(error instanceof CmsValidationError)) throw error;
        usable = false;
      }
    }
    const stale = Boolean(record && !usable);
    items.set(item.id, usable ? { ...item.value, ...overlay } : item.value);
    states.set(item.id, { stale, usable, complete: usable && keys.every((key) => Object.hasOwn(document, key)) });
  }
  return { items, states };
}

function sameTranslationSource(left: JsonValue, right: JsonValue): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((value, index) => sameTranslationSource(value, right[index]!));
  }
  const leftFields = left as Readonly<Record<string, JsonValue>>;
  const rightFields = right as Readonly<Record<string, JsonValue>>;
  const keys = Object.keys(leftFields);
  return keys.length === Object.keys(rightFields).length &&
    keys.every(key => Object.hasOwn(rightFields, key) && sameTranslationSource(leftFields[key]!, rightFields[key]!));
}

async function readCurrentTranslations(
  translation: Translation,
  keys: readonly string[],
  sources: readonly Record<string, JsonValue>[],
  locale: string,
  partialSource: boolean,
) {
  const cached = partialSource || !keys.length ? undefined : await optionalRenderTranslation(async () => translation.readCachedCurrent?.(keys, locale));
  const unresolved: number[] = [];
  const resolved = new Map<number, { source: TranslationSourceRecord; record?: TranslationRecord } | undefined>();
  for (let index = 0; index < keys.length; index += 1) {
    const record = cached?.[index];
    const business = sources[index];
    if (!record?.sourceChecksum || record.sourceVersion == null || !business) {
      unresolved.push(index);
      continue;
    }
    const checksum = sourceChecksum(business);
    if (checksum !== record.sourceChecksum) {
      unresolved.push(index);
      continue;
    }
    resolved.set(index, { source: cachedSource(keys[index] ?? "", record, business), record });
  }
  if (unresolved.length) {
    const loaded = await optionalRenderTranslation(() => readRenderTranslations(translation, unresolved.map((index) => keys[index] ?? ""), locale));
    unresolved.forEach((index, position) => resolved.set(index, loaded?.[position]));
  }
  return keys.map((_, index) => resolved.get(index));
}

function cachedSource(key: string, record: TranslationRecord, source: JsonValue): TranslationSourceRecord {
  return {
    key,
    groupKey: "",
    sourceLocale: "",
    source,
    checksum: record.sourceChecksum ?? "",
    version: record.sourceVersion ?? 0,
    updatedAt: "",
  };
}

function sourceChecksum(value: JsonValue) {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))));
}
