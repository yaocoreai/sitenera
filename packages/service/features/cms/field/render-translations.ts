import { log } from "@platform/log/index.ts";
import { readQueryMemo, type QueryMemo } from "@platform/service/query-memo.ts";
import type { Translation, TranslationRenderOptions, TranslationRenderRow } from "../../../common/translation/contracts.ts";

type RenderRow = TranslationRenderRow | undefined;
type TranslationReader = Pick<Translation, "getManyWithSource" | "getManyForRender" | "hasRecordsWithPrefix">;
type RenderReadOptions = { readOnly?: boolean; sourceChecksums?: ReadonlyMap<string, string> };
type Batch = { reads: { key: string; memoKey: string; includeSourceValue: boolean; sourceChecksum?: string }[]; result: Promise<readonly RenderRow[]> };
type LanguageReads = { records: Map<string, Promise<RenderRow>>; pending?: Batch; cmsPresent?: Promise<boolean> };
const renders = new WeakMap<QueryMemo, Map<string, LanguageReads>>();

export function hasRenderTranslationReader(translation: TranslationReader | undefined): translation is TranslationReader & Required<Pick<TranslationReader, "getManyForRender">> {
  return !!translation && "getManyForRender" in translation && typeof translation.getManyForRender === "function";
}

export async function readRenderTranslations(translation: TranslationReader, keys: readonly string[], locale: string, options?: RenderReadOptions) {
  const rows = await readRenderTranslationRows(translation, keys, locale, options);
  return rows.map(row => row?.translation);
}

export function readRenderTranslationRows(translation: TranslationReader, keys: readonly string[], locale: string, options?: RenderReadOptions & { includeSourceValue?: boolean }) {
  const readOnly = options?.readOnly === true;
  const includeSourceValue = !readOnly || options?.includeSourceValue !== false;
  const sourceChecksums = readOnly && includeSourceValue ? options?.sourceChecksums : undefined;
  const render = readQueryMemo();
  if (!render) return loadRows(translation, keys, locale, readOnly, { ...(includeSourceValue ? { sourceChecksums } : { omitSourceValuesFor: keys }) });
  let languages = renders.get(render);
  if (!languages) renders.set(render, languages = new Map());
  const batchKey = readOnly ? locale + ":read-only" : locale;
  let reads = languages.get(batchKey);
  if (!reads) languages.set(batchKey, reads = { records: new Map() });
  const language = reads;
  return Promise.all(keys.map(key => {
    const sourceKey = `source:${key}`;
    const sourceChecksum = sourceChecksums?.get(key);
    const memoKey = sourceChecksum ? `checksum:${sourceChecksum}:${key}` : includeSourceValue ? sourceKey : `head:${key}`;
    const known = language.records.get(sourceKey) ?? language.records.get(memoKey);
    if (known) return known;
    const batch = language.pending ??= startBatch(translation, locale, language, readOnly);
    const index = batch.reads.push({ key, memoKey, includeSourceValue, sourceChecksum }) - 1;
    const record = batch.result.then(rows => rows[index]);
    language.records.set(memoKey, record);
    return record;
  }));
}

async function loadRows(translation: TranslationReader, keys: readonly string[], locale: string, readOnly: boolean, options: TranslationRenderOptions): Promise<readonly RenderRow[]> {
  if (readOnly && hasRenderTranslationReader(translation)) {
    return translation.getManyForRender(keys, locale, options);
  }
  const rows = await translation.getManyWithSource(keys, locale, { requireRecord: true, ...(readOnly ? { repairCache: false } : {}) });
  return rows.map(record => record ? { translation: record } : undefined);
}

function startBatch(translation: TranslationReader, locale: string, language: LanguageReads, readOnly: boolean): Batch {
  const reads: Batch["reads"] = [];
  const result = Promise.resolve().then(async () => {
    delete language.pending;
    const keys = reads.map(read => read.key);
    const cms = !(readOnly && hasRenderTranslationReader(translation)) && keys.every(key => key.startsWith("cms."));
    if (cms && language.cmsPresent && !await language.cmsPresent) return [];
    try {
      const sourceValues = new Map<string, string | null>();
      for (const { key, includeSourceValue, sourceChecksum } of reads) {
        if (!includeSourceValue) continue;
        const existing = sourceValues.get(key);
        const requested = sourceChecksum ?? null;
        sourceValues.set(key, existing === undefined || existing === requested ? requested : null);
      }
      const sourceChecksums = new Map<string, string>();
      for (const [key, checksum] of sourceValues) if (checksum !== null) sourceChecksums.set(key, checksum);
      const rows = await loadRows(translation, keys, locale, readOnly, {
        omitSourceValuesFor: keys.filter(key => !sourceValues.has(key)), sourceChecksums,
      });
      if (cms && !language.cmsPresent && "hasRecordsWithPrefix" in translation && translation.hasRecordsWithPrefix) {
        language.cmsPresent = rows.some(Boolean) ? Promise.resolve(true) : translation.hasRecordsWithPrefix("cms.", locale).catch(() => true);
        if (!readOnly) await language.cmsPresent;
      }
      return rows;
    } catch (error) {
      for (const { memoKey } of reads) language.records.delete(memoKey);
      throw error;
    }
  });
  return { reads, result };
}

const translationReadBudgetMs = 250;
const documentTranslationReadBudgetMs = 1500;
const renderDeadlines = new WeakMap<QueryMemo, number>();

export async function optionalRenderTranslation<T>(read: () => Promise<T>, options?: { document?: boolean }): Promise<T | undefined> {
  const render = options?.document ? undefined : readQueryMemo();
  const deadline = (render && renderDeadlines.get(render)) || Date.now() + (options?.document ? documentTranslationReadBudgetMs : translationReadBudgetMs);
  if (render) renderDeadlines.set(render, deadline);
  const remaining = deadline - Date.now();
  if (remaining <= 0) return undefined;
  let cancelTimer: (() => void) | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<undefined>(resolve => {
        const timer = setTimeout(resolve, remaining);
        cancelTimer = () => clearTimeout(timer);
      }),
    ]);
  } catch (error) {
    log.warn({ module: "cms", feature: "render-translation", message: "Using source content after a translation read failed", error });
    return undefined;
  } finally {
    cancelTimer?.();
  }
}
