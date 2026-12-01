import type { TranslationRetryResult, TranslationWorkProgress } from "./work.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { DatabaseStatement } from "@platform/capability/contracts.ts";
import type { Queue } from "../queue/model/contracts.ts";

export type TranslationJobEnqueuer = Pick<Queue, "enqueue"> & Readonly<{
  prepareRecordEffects?(): Promise<void>;
}>;

export const translationOrigins = ["translated", "copied"] as const;
export type TranslationOrigin = (typeof translationOrigins)[number];

export type TranslationRecord = Readonly<{
  key: string;
  locale: string;
  value: JsonValue;
  revision: number;
  sourceChecksum: string | null;
  sourceVersion: number | null;
  origin: TranslationOrigin | null;
  createdAt: string;
  updatedAt: string;
}>;

export type TranslationWrite = Readonly<{
  key: string;
  locale: string;
  value: JsonValue;
  expectedRevision?: number | null;
  origin?: "translated";
  sourceChecksum?: string | null;
  sourceVersion?: number | null;
}>;

export type TranslationCopy = Readonly<{
  locale: string;
  value: JsonValue;
}>;

export type TranslationClear =
  | Readonly<{ key: string; locale: string }>
  | Readonly<{ key: string; locale?: undefined }>
  | Readonly<{ prefix: string }>
  | Readonly<{ groupKey: string; declarationRevision?: number }>;

export type TranslationSetGroupLocales = Readonly<{
  groupKey: string;
  sourceLocale: string;
  locales: readonly string[];
  declarationRevision?: number;
}>;

export type TranslationGroupLocaleChange = Readonly<{
  added: readonly string[];
  removed: readonly string[];
}>;

export type TranslationProgressCounts = Readonly<{
  sources: number;
  targets: number;
  translated: number;
  expired: number;
  untranslated: number;
}>;

export type TranslationGroupProgress = TranslationProgressCounts & Readonly<{
  groupKey: string;
}>;

export type TranslationProgress = Readonly<{
  declared: TranslationProgressCounts;
  undeclaredSources: number;
  failures?: readonly { locale: string; reason: string | null; total: number }[];
  groups: readonly TranslationGroupProgress[];
}>;

export const translationLocaleStatuses = ["translated", "expired", "untranslated"] as const;
export type TranslationLocaleStatus = (typeof translationLocaleStatuses)[number];

export type TranslationSourceProgress = Readonly<{
  key: string;
  groupKey: string;
  sourceLocale: string;
  updatedAt: string;
  targets: number;
  translated: number;
  expired: number;
  untranslated: number;
}>;

export type TranslationSourceLocaleProgress = Readonly<{
  locale: string;
  status: TranslationLocaleStatus;
  origin: TranslationOrigin | null;
  sourceVersion: number | null;
  translating: boolean;
  work: TranslationWorkProgress | null;
}>;

export type TranslationSourceDetail = TranslationSourceProgress & Readonly<{
  version: number;
  source: JsonValue;
  context?: string;
  locales: readonly TranslationSourceLocaleProgress[];
}>;

export type TranslationSourceQuery = Readonly<{
  groupKey?: string;
  status?: TranslationLocaleStatus;
  page: number;
  pageSize: number;
}>;

export type TranslationSourcePage = Readonly<{
  items: readonly TranslationSourceProgress[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}>;

export type TranslationSourceRecord = Readonly<{
  key: string;
  groupKey: string;
  sourceLocale: string;
  source: JsonValue;
  checksum: string;
  version: number;
  updatedAt: string;
  context?: string;
}>;

export type TranslationListQuery = Readonly<{
  key?: string;
  keyPrefix?: string;
  keyPrefixes?: readonly string[];
  keySuffix?: string;
  locale?: string;
  page: number;
  pageSize: number;
}>;

export type TranslationPage = Readonly<{
  items: readonly TranslationRecord[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}>;

export type TranslationWithSource = Readonly<{ source: TranslationSourceRecord; record?: TranslationRecord }>;

export type TranslationRenderRow = Readonly<{
  translation?: TranslationWithSource;
  intent?: Readonly<{
    state: "pending" | "clearing" | "empty" | "ready" | "retiring";
    sourceChecksum: string | null;
  }>;
}>;

export type TranslationRenderOptions = Readonly<{
  omitSourceValuesFor?: readonly string[];
  sourceChecksums?: ReadonlyMap<string, string>;
}>;

export interface Translation {
  get(key: string, locale: string): Promise<TranslationRecord | undefined>;
  getMany(keys: readonly string[], locale: string): Promise<readonly (TranslationRecord | undefined)[]>;
  readCachedCurrent(keys: readonly string[], locale: string): Promise<readonly (TranslationRecord | undefined)[]>;
  hasRecordsWithPrefix?(prefix: string, locale: string): Promise<boolean>;
  getManyWithSource(keys: readonly string[], locale: string, options?: { requireRecord?: boolean; repairCache?: boolean }): Promise<readonly (TranslationWithSource | undefined)[]>;
  getManyForRender?(keys: readonly string[], locale: string, options?: TranslationRenderOptions): Promise<readonly (TranslationRenderRow | undefined)[]>;
  list(input: TranslationListQuery): Promise<TranslationPage>;
  put(input: TranslationWrite): Promise<TranslationRecord>;
  submit(groupKey: string, key: string, value: JsonValue, copies?: readonly TranslationCopy[], options?: { context?: string; targetLocale?: string }): Promise<void>;
  submitGuarded(
    groupKey: string,
    key: string,
    value: JsonValue,
    guard: DatabaseStatement,
    copies?: readonly TranslationCopy[],
    options?: { context?: string; enqueue?: boolean },
  ): Promise<Readonly<{ checksum: string }> | undefined>;
  submitIfMissing(groupKey: string, key: string, value: JsonValue, guard?: DatabaseStatement, options?: { context?: string }): Promise<boolean>;
  retry(input: Readonly<{ key: string; locale?: string } | { all: true }>): Promise<TranslationRetryResult>;
  setGroupLocales(input: TranslationSetGroupLocales): Promise<TranslationGroupLocaleChange>;
  progress(): Promise<TranslationProgress>;
  listSources(input: TranslationSourceQuery): Promise<TranslationSourcePage>;
  readSource(key: string): Promise<TranslationSourceDetail | undefined>;
  clear(input: TranslationClear, options?: { guard?: DatabaseStatement }): Promise<void>;
  delete(key: string, locale: string, expectedRevision: number): Promise<boolean>;
  deletePrefix(prefix: string): Promise<number>;
}
