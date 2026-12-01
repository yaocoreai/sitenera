import { forwardRef, useImperativeHandle, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Languages } from "lucide-react";

import { isNotFound } from "@admin/api/http/error-details";
import {
  translationApi,
  type TranslationRecord,
  type TranslationSourceDetail,
  type TranslationSourceLocaleProgress,
  type TranslationValue,
} from "@admin/api/modules/translation";
import { Button } from "@admin/common/ui/button";
import { TranslationSheet, type TranslationSavedReview } from "./translation-sheet";
import { t, msg } from "@admin/common/i18n";


const pollIntervalMs = 800;

function translationControlQueryKey(translationKey: string) {
  return ["internal", "translation", "control", translationKey] as const;
}

function translationRecordsQueryKey(translationKey: string, stamp: string | undefined) {
  return [...translationControlQueryKey(translationKey), "records", stamp] as const;
}

export type TranslationControlHandle = {
  reload: () => void;
};

export type TranslationControlProps = {
  translationKey: string;
  label?: string;
  className?: string;
  size?: "default" | "sm" | "lg" | "icon";
};

export const TranslationControl = forwardRef<TranslationControlHandle, TranslationControlProps>(
  function TranslationControl({ translationKey, label, className, size = "default" }, ref) {
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const queryKey = translationControlQueryKey(translationKey);
    const sourceQuery = useQuery({
      queryKey,
      enabled: translationKey.length > 0,
      queryFn: ({ signal }) => loadTranslationSource(translationKey, signal),
      refetchInterval: (current) => (shouldPollTranslation(current.state.data) ? pollIntervalMs : false),
    });
    const recordsStamp = sourceQuery.data ? translationRecordsStamp(sourceQuery.data) : undefined;
    const recordsKey = translationRecordsQueryKey(translationKey, recordsStamp);
    const recordsEnabled = open && translationKey.length > 0 && sourceQuery.data != null;
    const recordsQuery = useQuery({
      queryKey: recordsKey,
      enabled: recordsEnabled,
      queryFn: ({ signal }) => listTranslationRecords(translationKey, signal),
      placeholderData: keepPreviousData,
    });
    const refetchSource = sourceQuery.refetch;
    useImperativeHandle(ref, () => ({
      reload() {
        void refetchSource();
      },
    }), [refetchSource]);
    const progress = sourceQuery.isPending && sourceQuery.data === undefined
      ? { complete: false, fraction: "", label: "", description: t("Loading translation progress.") }
      : describeProgress(sourceQuery.data ?? undefined, sourceQuery.isError ? sourceQuery.error : undefined);
    const saved = reviewOf(
      translationKey,
      queryKey,
      recordsKey,
      sourceQuery,
      recordsQuery,
      open,
      queryClient,
      progress,
    );
    const active = sourceQuery.data?.locales.some(({ translating, work }) =>
      translating || work?.state === "queued" || work?.state === "running" || work?.state === "retry_wait",
    );
    const showFraction = !progress.complete && progress.fraction.length > 0 && (size !== "icon" || active === true);
    const labelText = label ? t(label) : undefined;
    return (
      <>
        <Button
          type="button"
          variant="outline"
          size={size === "icon" && showFraction ? "default" : size}
          className={className}
          title={labelText ? t("{label}. {description}", { label: labelText, description: progress.description }) : progress.description}
          aria-label={translationButtonLabel(labelText, progress, showFraction)}
          onClick={() => setOpen(true)}
        >
          <Languages />
          {labelText ? <span className="font-normal">{labelText}</span> : null}
          {showFraction ? <span>{progress.fraction}</span> : null}
        </Button>
        <TranslationSheet open={open} onOpenChange={setOpen} saved={saved} />
      </>
    );
  },
);

function reviewOf(
  translationKey: string,
  queryKey: ReturnType<typeof translationControlQueryKey>,
  recordsKey: ReturnType<typeof translationRecordsQueryKey>,
  sourceQuery: {
    isPending: boolean;
    isError: boolean;
    error: unknown;
    data?: TranslationSourceDetail | null;
  },
  recordsQuery: {
    isFetching: boolean;
    isError: boolean;
    error: unknown;
    data?: readonly TranslationRecord[];
  },
  sheetOpen: boolean,
  queryClient: ReturnType<typeof useQueryClient>,
  progress: ReturnType<typeof describeProgress>,
): TranslationSavedReview {
  const detail = sourceQuery.data ?? undefined;
  const records = new Map((recordsQuery.data ?? []).map((record) => [record.locale.toLowerCase(), record]));
  const recordsExpected = sheetOpen && sourceQuery.data != null;
  const recordsFailed = recordsExpected
    && recordsQuery.isError
    && !recordsQuery.isFetching
    && recordsQuery.data === undefined;
  const failure = sourceQuery.isError && sourceQuery.data == null
    ? sourceQuery.error
    : recordsFailed
      ? recordsQuery.error
      : undefined;
  const sourceMissing = sourceQuery.isPending && sourceQuery.data === undefined;
  const recordsPending = recordsExpected && !recordsFailed && recordsQuery.data === undefined;
  return {
    description: progress.fraction ? t("{fraction}. {description}", { fraction: progress.fraction, description: progress.description }) : progress.description,
    sourceLocale: detail?.sourceLocale ?? "",
    version: detail?.version,
    source: detail?.source,
    pending: failure === undefined && (sourceMissing || recordsPending),
    error: failure instanceof Error ? t(failure.message) : failure === undefined ? undefined : t("Failed to load translations."),
    locales: (detail?.locales ?? []).map((locale) => {
      const record = records.get(locale.locale.toLowerCase());
      return {
        locale: locale.locale,
        status: locale.status,
        origin: locale.origin,
        sourceVersion: locale.sourceVersion,
        translating: locale.translating,
        work: locale.work,
        ...(record ? { value: record.value, revision: record.revision } : {}),
      };
    }),
    onSave: async (locale, value, expectedRevision) => {
      await rememberTranslation(queryClient, queryKey, recordsKey, await translationApi.update({
        key: translationKey,
        locale,
        value: value as TranslationValue,
        expectedRevision,
        ...(detail?.version === undefined ? {} : { sourceVersion: detail.version }),
      }));
    },
    onCreate: async (locale, value) => {
      await rememberTranslation(queryClient, queryKey, recordsKey, await translationApi.update({
        key: translationKey,
        locale,
        value: value as TranslationValue,
        ...(detail?.version === undefined ? {} : { sourceVersion: detail.version }),
      }));
    },
  };
}

async function rememberTranslation(
  queryClient: ReturnType<typeof useQueryClient>,
  queryKey: ReturnType<typeof translationControlQueryKey>,
  recordsKey: ReturnType<typeof translationRecordsQueryKey>,
  updated: TranslationRecord,
) {
  await queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData<readonly TranslationRecord[]>(recordsKey, (current) => replaceTranslationRecord(current, updated));
  await queryClient.invalidateQueries({ queryKey });
}

function translationButtonLabel(
  label: string | undefined,
  progress: { fraction: string; description: string },
  showFraction: boolean,
) {
  if (!showFraction) {
    return label
      ? t("{label}. {description}", { label, description: progress.description })
      : t("Translations. {description}", { description: progress.description });
  }
  return label
    ? t("{label}. {fraction}. {description}", { label, fraction: progress.fraction, description: progress.description })
    : t("Translations {fraction}. {description}", { fraction: progress.fraction, description: progress.description });
}

function describeProgress(detail: TranslationSourceDetail | undefined, error: unknown) {
  if (error && detail === undefined) {
    return { complete: false, fraction: "", label: t("Unavailable"), description: t("Translation progress could not be loaded.") };
  }
  if (!detail) {
    return {
      complete: false,
      fraction: "",
      label: t("Not registered"),
      description: t("This key is not registered yet. Save the source to start translation."),
    };
  }
  if (detail.targets === 0) {
    return {
      complete: true,
      fraction: "",
      label: "",
      description: t("{sourceLocale} is the only language, so there is nothing to translate.", { sourceLocale: detail.sourceLocale }),
    };
  }
  const missing = detail.untranslated;
  const expired = detail.expired;
  const open = missing + expired;
  const translating = detail.locales.filter((locale) => locale.translating).length;
  const queued = detail.locales.filter((locale) => locale.work?.state === "queued" || locale.work?.state === "retry_wait" || (locale.work?.state === "running" && !locale.translating)).length;
  const failed = detail.locales.filter((locale) => locale.work?.state === "failed").length;
  const complete = open === 0;
  const pendingParts = [
    missing ? t("{count} of {total} languages are not translated", { count: missing, total: detail.targets }) : "",
    expired ? t("{count} of {total} languages are expired", { count: expired, total: detail.targets }) : "",
  ].filter(Boolean);
  const pending = `${t("Version {version}.", { version: detail.version })} ${pendingParts.join(" ")}`;
  return {
    complete,
    fraction: `${detail.translated} / ${detail.targets}`,
    label: complete ? "" : t(failed ? "Failed" : expired && !missing ? msg("Expired") : msg("Untranslated")),
    description: complete
      ? t("Version {version}. All {targets} languages are translated.", { version: detail.version, targets: detail.targets })
      : [pending, translating ? t("{count} in progress", { count: translating }) : "", queued ? t("{count} queued", { count: queued }) : "", failed ? t("{count} failed", { count: failed }) : ""].filter(Boolean).join(" "),
  };
}

function shouldPollTranslation(detail: TranslationSourceDetail | null | undefined) {
  if (!detail || detail.targets === 0) return false;
  return detail.locales.some((locale) => locale.status !== "translated" && locale.work?.state !== "failed");
}

function translationRecordsStamp(detail: TranslationSourceDetail) {
  return [
    detail.version,
    ...detail.locales.map((locale) => translationLocaleStamp(locale)),
  ].join("|");
}

function translationLocaleStamp(locale: TranslationSourceLocaleProgress) {
  return [locale.locale, locale.status, locale.origin ?? "", locale.sourceVersion ?? ""].join(":");
}

function replaceTranslationRecord(current: readonly TranslationRecord[] | undefined, updated: TranslationRecord) {
  if (!current) return [updated];
  const localeKey = updated.locale.toLowerCase();
  return current.some((record) => record.locale.toLowerCase() === localeKey)
    ? current.map((record) => record.locale.toLowerCase() === localeKey ? updated : record)
    : [...current, updated];
}

async function loadTranslationSource(key: string, signal: AbortSignal) {
  return translationApi.readSource(key, { signal }).catch((error: unknown) => {
    if (isNotFound(error)) return null;
    throw error;
  });
}

const translationListPageSize = 100;

async function listTranslationRecords(key: string, signal: AbortSignal) {
  const items: TranslationRecord[] = [];
  let page = 1;
  let pageCount = 1;
  do {
    const listed = await translationApi.list({ key, page, pageSize: translationListPageSize }, { signal });
    items.push(...listed.items);
    pageCount = listed.pageCount;
    if (listed.items.length === 0) break;
    page += 1;
  } while (page <= pageCount);
  return items;
}
