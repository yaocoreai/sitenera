import { requestService, type ServiceRequestOptions } from "../http/function";

export type TranslationValue =
  | string
  | number
  | boolean
  | null
  | TranslationValue[]
  | { readonly [key: string]: TranslationValue };

export type TranslationOrigin = "translated" | "copied";

export type TranslationRecord = Readonly<{
  key: string;
  locale: string;
  value: TranslationValue;
  revision: number;
  sourceChecksum: string | null;
  sourceVersion: number | null;
  origin: TranslationOrigin | null;
  createdAt: string;
  updatedAt: string;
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

export type TranslationLocaleStatus = "translated" | "expired" | "untranslated";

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

export const translationWorkStates = ["queued", "running", "retry_wait", "failed"] as const;
export type TranslationWorkState = (typeof translationWorkStates)[number];

export type TranslationWorkProgress = Readonly<{
  state: TranslationWorkState;
  attemptCount: number;
  nextAttemptAt: string;
  leaseUntil: string | null;
  lastError: string | null;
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
  source: TranslationValue;
  context?: string;
  locales: readonly TranslationSourceLocaleProgress[];
}>;

export type TranslationSourceQuery = Readonly<{
  groupKey?: string;
  status?: TranslationLocaleStatus;
  page?: number;
  pageSize?: number;
}>;

export type TranslationSourcePage = Readonly<{
  items: readonly TranslationSourceProgress[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}>;

export type TranslationListQuery = Readonly<{
  key?: string;
  keyPrefix?: string;
  keyPrefixes?: readonly string[];
  keySuffix?: string;
  locale?: string;
  page?: number;
  pageSize?: number;
}>;

export type TranslationList = Readonly<{
  items: readonly TranslationRecord[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}>;

export const translationApi = {
  list: (input: TranslationListQuery, options?: ServiceRequestOptions) =>
    requestService<TranslationList>("GET", "admin/translation/list", input, options),
  read: (key: string, locale: string) =>
    requestService<TranslationRecord>("GET", "admin/translation/read", { key, locale }),
  update: (input: Readonly<{
    key: string;
    locale: string;
    value: TranslationValue;
    expectedRevision?: number;
    sourceChecksum?: string | null;
    sourceVersion?: number | null;
  }>) => requestService<TranslationRecord>("PATCH", "admin/translation/update", input),
  generate: (input: Readonly<{
    sourceLocale: string;
    targetLocale: string;
    value: TranslationValue;
    previous?: TranslationValue;
    context?: string;
  }>) => requestService<{ value: TranslationValue; synced: boolean }>("POST", "admin/translation/generate", input),
  ui: (input: Readonly<{ locale: string; texts: readonly string[]; follow?: boolean }>, options?: ServiceRequestOptions) =>
    requestService<{ translations: Record<string, string>; pending: readonly string[] }>("POST", "admin/translation/ui", {
      locale: input.locale,
      texts: [...input.texts],
      ...(input.follow ? { follow: true } : {}),
    }, options),
  catalog: (input: Readonly<{
    locale: string;
    scenes: readonly Readonly<{ key: string; checksum: string; context: string; stamp?: string }>[];
  }>, options?: ServiceRequestOptions) => requestService<Readonly<{
    updates: Readonly<Record<string, Readonly<{ stamp: string; texts: Readonly<Record<string, string>> }> | null>>;
    changedSources: readonly string[];
    states: Readonly<Record<string, TranslationWorkState>>;
  }>>("POST", "admin/translation/catalog", input, options),
  scenes: (input: Readonly<{
    locale: string;
    scenes: readonly Readonly<{ key: string; context: string; texts: Readonly<Record<string, string>> }>[];
  }>, options?: ServiceRequestOptions) => requestService<{ locale: string; submitted: number }>("POST", "admin/translation/scenes", input, options),
  delete: (input: Readonly<{ key: string; locale: string; expectedRevision: number }>) =>
    requestService<{ key: string; locale: string; deleted: boolean }>(
      "DELETE",
      "admin/translation/delete",
      input,
    ),
  retryPending: () => requestService<{ dispatched: number; skipped: number; failed: number }>("POST", "admin/translation/retry", { all: true }),
  clearGroup: (input: Readonly<{ groupKey: string; declarationRevision?: number }>) =>
    requestService<{ groupKey: string; cleared: boolean }>("DELETE", "admin/translation/clear-group", input),
  progress: () => requestService<TranslationProgress>("GET", "admin/translation/progress"),
  sources: (input: TranslationSourceQuery) =>
    requestService<TranslationSourcePage>("GET", "admin/translation/sources", input),
  readSource: (key: string, options?: ServiceRequestOptions) =>
    requestService<TranslationSourceDetail>("GET", "admin/translation/read-source", { key }, options),
};
