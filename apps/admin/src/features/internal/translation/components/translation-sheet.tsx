import { useRef, useState, type ReactNode } from "react";
import { ChevronDown, Languages, Sparkles } from "lucide-react";
import { toast } from "sonner";

import { translationApi, type TranslationLocaleStatus, type TranslationOrigin, type TranslationValue, type TranslationWorkProgress } from "@admin/api/modules/translation";
import { translationLocaleLabel } from "@admin/api/modules/translation-locale-label";
import { CodeEditor } from "@admin/common/editor/codemirror";
import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@admin/common/ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@admin/common/ui/empty";
import { Spinner } from "@admin/common/ui/spinner";
import { cn } from "@admin/common/utils/style";
import { t, msg } from "@admin/common/i18n";

export type TranslationLocaleDrafts = Readonly<Record<string, unknown>>;

export type TranslationSavedLocale = Readonly<{
  locale: string;
  status: TranslationLocaleStatus;
  origin: TranslationOrigin | null;
  sourceVersion: number | null;
  translating: boolean;
  work?: TranslationWorkProgress | null;
  value?: unknown;
  revision?: number;
}>;

export type TranslationSavedReview = Readonly<{
  description: string;
  sourceLocale: string;
  version?: number;
  source: unknown;
  locales: readonly TranslationSavedLocale[];
  pending?: boolean;
  error?: string;
  onSave: (locale: string, value: unknown, expectedRevision: number) => Promise<void>;
  onCreate: (locale: string, value: unknown) => Promise<void>;
}>;

type TranslationSheetBase = Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
}>;

/** Edit locale drafts from a source. The caller owns the language list and receives the drafts. */
export type TranslationDraftSheetProps = TranslationSheetBase & Readonly<{
  source?: unknown;
  initialDrafts?: Readonly<Record<string, unknown>>;
  locales: readonly string[];
  defaultLocale: string;
  onConfirm: (drafts: TranslationLocaleDrafts) => Promise<void>;
  /** When false, the caller reports success. The sheet still closes after confirm. */
  successToast?: boolean;
}>;

/** Review and save translations the caller already loaded. */
export type TranslationSavedSheetProps = TranslationSheetBase & Readonly<{
  saved: TranslationSavedReview;
}>;

export type TranslationSheetProps = TranslationDraftSheetProps | TranslationSavedSheetProps;

const finishedStatuses = new Set<TranslationLocaleStatus>(["translated"]);

export function TranslationSheet(props: TranslationSheetProps) {
  if ("saved" in props) {
    return (
      <SavedTranslationSheet
        open={props.open}
        onOpenChange={props.onOpenChange}
        saved={props.saved}
      />
    );
  }
  return <DraftTranslationSheet {...props} />;
}

function DraftTranslationSheet({
  open,
  onOpenChange,
  source,
  initialDrafts,
  onConfirm,
  successToast = true,
  locales: localeList,
  defaultLocale,
}: TranslationDraftSheetProps) {
  const locales = [...new Set(localeList.filter((locale) => locale))];
  const serialized = serializeSource(source);
  const sourceText = serialized.text;
  const localeKey = locales.join("\n");
  const otherLocales = locales.filter((locale) => locale !== defaultLocale);
  const draftText = (locale: string) => {
    const initial = initialDrafts?.[locale] ?? initialDrafts?.[locale.toLowerCase()];
    if (initial === undefined) return sourceText;
    const text = serializeSource(initial).text;
    return text.trim() ? text : sourceText;
  };
  const draftKey = open
    ? `${localeKey}\n${defaultLocale}\n${sourceText}\n${otherLocales.map((locale) => `${locale}\n${draftText(locale)}`).join("\n")}`
    : "";
  const [appliedKey, setAppliedKey] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftsRef = useRef(drafts);
  const submitting = useRef(false);
  const generatingRef = useRef<string | undefined>(undefined);
  const session = useRef(0);
  const [generating, setGenerating] = useState<string>();
  const [expandSignal, setExpandSignal] = useState<Record<string, number>>({});
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (appliedKey !== draftKey) {
    setAppliedKey(draftKey);
    session.current += 1;
    if (open) {
      const next = Object.fromEntries(otherLocales.map((locale) => [locale, draftText(locale)]));
      draftsRef.current = next;
      setDrafts(next);
      setError(serialized.error);
    } else {
      setExpandSignal({});
    }
  }
  const canConfirm = !serialized.error
    && !generating
    && otherLocales.length > 0
    && hasEditorText(sourceText)
    && otherLocales.every((locale) => hasEditorText(drafts[locale] ?? sourceText));
  const generate = async (locale: string) => {
    if (generatingRef.current || !hasEditorText(sourceText)) return;
    generatingRef.current = locale;
    setGenerating(locale);
    setError(undefined);
    const token = session.current;
    try {
      const result = await translateLocale({
        sourceLocale: defaultLocale,
        targetLocale: locale,
        sourceText,
        currentText: draftsRef.current[locale] ?? sourceText,
      });
      if (token !== session.current) return;
      const next = { ...draftsRef.current, [locale]: result.text };
      draftsRef.current = next;
      setDrafts(next);
      setExpandSignal((current) => ({ ...current, [locale]: (current[locale] ?? 0) + 1 }));
      toast.success(translationResultMessage(locale, result.synced));
    } catch (cause) {
      const message = cause instanceof Error ? t(cause.message) : t("Translation failed");
      setError(message);
      toast.error(message);
    } finally {
      generatingRef.current = undefined;
      setGenerating(undefined);
    }
  };
  const submit = async () => {
    if (submitting.current || generatingRef.current || !canConfirm) return;
    submitting.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const values: Record<string, unknown> = {};
      for (const locale of otherLocales) {
        const text = draftsRef.current[locale] ?? sourceText;
        if (!hasEditorText(text)) throw new Error(t("{locale} is empty", { locale }));
        values[locale] = JSON.parse(text) as unknown;
      }
      await onConfirm(values);
      if (successToast) toast.success(t("Saved."));
      submitting.current = false;
      onOpenChange(false);
    } catch (cause) {
      const message = cause instanceof Error ? t(cause.message) : t("Save failed");
      setError(message);
      toast.error(message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  return (
    <PageSheet
      open={open}
      agentClose={{ blocked: () => submitting.current || generatingRef.current ? "form_busy"
        : otherLocales.some((locale) => draftsRef.current[locale] !== draftText(locale)) ? "unsaved_form_draft" : undefined }}
      onOpenChange={(next) => {
        if (!next && (submitting.current || generatingRef.current)) return;
        onOpenChange(next);
      }}
      size="editor"
      title={t("Translations")}
      description={t("Each language starts with the source. Confirm returns those drafts.")}
      bodyClassName="flex flex-col gap-2 overflow-y-auto p-4"
      footerClassName="border-t"
      footer={
        <Button type="button" disabled={busy || !canConfirm} onClick={() => void submit()}>
          {busy ? t("Saving...") : t("Confirm")}
        </Button>
      }
    >
      {serialized.error ? null : locales.length === 0 ? (
        <TranslationEmptyState title={t("No languages")} description={t("No languages to translate.")} />
      ) : locales.map((locale) => (
        <LocaleDraft
          key={locale}
          locale={locale}
          sourceLocale={locale === defaultLocale}
          text={locale === defaultLocale ? sourceText : drafts[locale] ?? sourceText}
          expandSignal={expandSignal[locale] ?? 0}
          onChange={locale === defaultLocale ? undefined : (value) => {
            draftsRef.current = { ...draftsRef.current, [locale]: value };
            setDrafts(draftsRef.current);
          }}
          generate={locale === defaultLocale ? undefined : {
            busy: generating === locale,
            disabled: Boolean(generating) || !hasEditorText(sourceText),
            onGenerate: () => generate(locale),
          }}
        />
      ))}
      {error ? <p className="text-sm text-destructive">{t(error)}</p> : null}
    </PageSheet>
  );
}

function sameJson(left: string, right: string) {
  if (left === right) return true;
  try {
    return JSON.stringify(JSON.parse(left)) === JSON.stringify(JSON.parse(right));
  } catch {
    return false;
  }
}

function serializeSource(source: unknown) {
  try {
    return { text: JSON.stringify(source, null, 2) ?? "", error: undefined };
  } catch (cause) {
    return { text: "", error: cause instanceof Error ? t(cause.message) : t("Source is not JSON") };
  }
}

function hasEditorText(text: string | undefined) {
  return Boolean(text?.trim());
}

async function translateLocale(input: Readonly<{
  sourceLocale: string;
  targetLocale: string;
  sourceText: string;
  currentText: string;
}>) {
  const source = JSON.parse(input.sourceText) as TranslationValue;
  let previous: TranslationValue | undefined;
  if (hasEditorText(input.currentText) && !sameJson(input.currentText, input.sourceText)) {
    try {
      previous = JSON.parse(input.currentText) as TranslationValue;
    } catch {
      previous = undefined;
    }
  }
  const result = await translationApi.generate({
    sourceLocale: input.sourceLocale,
    targetLocale: input.targetLocale,
    value: source,
    ...(previous === undefined ? {} : { previous }),
  });
  return {
    text: JSON.stringify(result.value, null, 2),
    synced: result.synced,
  };
}

function translationResultMessage(locale: string, synced: boolean) {
  return synced
    ? t("Translation AI is not configured. Copied the source into {locale}.", { locale })
    : t("Translated {locale}.", { locale });
}

function SavedTranslationSheet({
  open,
  onOpenChange,
  saved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  saved: TranslationSavedReview;
}) {
  const sourceText = serializeSource(saved.source).text;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [held, setHeld] = useState<Record<string, string>>({});
  const [savingLocale, setSavingLocale] = useState<string>();
  const [generating, setGenerating] = useState<string>();
  const [expandSignal, setExpandSignal] = useState<Record<string, number>>({});
  const generatingRef = useRef<string | undefined>(undefined);
  const session = useRef(0);
  const [error, setError] = useState<string>();
  const [wasOpen, setWasOpen] = useState(open);
  const [seenVersion, setSeenVersion] = useState(saved.version);
  const versionChanged = seenVersion !== saved.version;
  if (wasOpen !== open) {
    setWasOpen(open);
    session.current += 1;
    if (!open) {
      setExpandSignal({});
      if (Object.keys(drafts).length > 0 || Object.keys(held).length > 0 || error) {
        setDrafts({});
        setHeld({});
        setError(undefined);
      }
    }
  }
  if (versionChanged) {
    setSeenVersion(saved.version);
    session.current += 1;
    if (Object.keys(drafts).length > 0) setDrafts({});
    if (Object.keys(held).length > 0) setHeld({});
  }
  const caughtUp = Object.keys(held).filter((locale) => {
    const current = saved.locales.find((item) => item.locale === locale);
    return current?.value !== undefined && sameJson(held[locale] ?? "", serializeSource(current.value).text);
  });
  if (caughtUp.length > 0) {
    setHeld((current) => {
      if (!caughtUp.some((locale) => Object.hasOwn(current, locale))) return current;
      const next = { ...current };
      for (const locale of caughtUp) delete next[locale];
      return next;
    });
  }
  const lockedLocales = versionChanged ? [] : saved.locales.flatMap((locale) =>
    locale.translating ? [locale.locale] : [],
  );
  if (lockedLocales.some((locale) => drafts[locale] !== undefined)) {
    setDrafts((current) => {
      const next = { ...current };
      for (const locale of lockedLocales) delete next[locale];
      return next;
    });
  }
  const nothingRegistered = !saved.pending && !saved.error && !saved.sourceLocale && saved.locales.length === 0;
  return (
    <PageSheet
      open={open}
      agentClose={{ blocked: () => savingLocale || generatingRef.current ? "form_busy"
        : Object.keys(drafts).length ? "unsaved_form_draft" : undefined }}
      onOpenChange={(next) => {
        if (!next && (savingLocale || generatingRef.current)) return;
        onOpenChange(next);
      }}
      size="editor"
      title={t("Translations")}
      description={nothingRegistered ? undefined : saved.description}
      bodyClassName="flex flex-col gap-2 overflow-y-auto px-4 pb-4"
    >
      {saved.pending ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{t("Loading translations…")}</p>
      ) : saved.error ? (
        <p className="text-sm text-destructive">{t(saved.error)}</p>
      ) : nothingRegistered ? (
        <TranslationEmptyState title={t("No translations")} description={saved.description} />
      ) : (
        <>
          {saved.sourceLocale ? (
            <LocaleDraft
              locale={saved.sourceLocale}
              sourceLocale
              text={sourceText}
            />
          ) : null}
          {saved.locales.map((locale) => {
            const editable = localeEditable(locale);
            const stored = locale.value === undefined ? "" : serializeSource(locale.value).text;
            const hold = held[locale.locale];
            const showingHold = hold !== undefined && !sameJson(hold, stored);
            const draft = drafts[locale.locale];
            const canEdit = !locale.translating && (editable || draft !== undefined);
            const text = canEdit
              ? (draft ?? (showingHold ? hold : stored))
              : (showingHold ? hold : stored);
            const label = translationLocaleLabel(locale.status);
            const writeDraft = (value: string) => setDrafts((current) => {
              if (value === stored || (hold !== undefined && value === hold)) {
                if (current[locale.locale] === undefined) return current;
                const next = { ...current };
                delete next[locale.locale];
                return next;
              }
              return { ...current, [locale.locale]: value };
            });
            return (
              <LocaleDraft
                key={locale.locale}
                locale={locale.locale}
                sourceLocale={false}
                status={label}
                text={text}
                expandSignal={expandSignal[locale.locale] ?? 0}
                onChange={canEdit && generating !== locale.locale ? writeDraft : undefined}
                note={canEdit || showingHold ? undefined : localeNote(locale, hasEditorText(text))}
                emptyTitle={canEdit || showingHold ? undefined : localeEmptyTitle(locale)}
                generate={{
                  busy: generating === locale.locale,
                  disabled: Boolean(generating) || locale.translating || !saved.sourceLocale || !hasEditorText(sourceText),
                  onGenerate: () => {
                    if (generatingRef.current || locale.translating || !saved.sourceLocale || !hasEditorText(sourceText)) return;
                    generatingRef.current = locale.locale;
                    setGenerating(locale.locale);
                    setError(undefined);
                    const token = session.current;
                    void translateLocale({
                      sourceLocale: saved.sourceLocale,
                      targetLocale: locale.locale,
                      sourceText,
                      currentText: text,
                    }).then(async (result) => {
                      if (token !== session.current) return;
                      writeDraft(result.text);
                      setExpandSignal((current) => ({ ...current, [locale.locale]: (current[locale.locale] ?? 0) + 1 }));
                      const value = JSON.parse(result.text) as unknown;
                      if (locale.revision === undefined) await saved.onCreate(locale.locale, value);
                      else await saved.onSave(locale.locale, value, locale.revision);
                      if (token !== session.current) return;
                      setHeld((current) => ({ ...current, [locale.locale]: result.text }));
                      setDrafts((current) => {
                        if (current[locale.locale] === undefined) return current;
                        const next = { ...current };
                        delete next[locale.locale];
                        return next;
                      });
                      toast.success(translationResultMessage(locale.locale, result.synced));
                    }).catch((cause: unknown) => {
                      const message = cause instanceof Error ? t(cause.message) : t("Translation failed");
                      setError(message);
                      toast.error(message);
                    }).finally(() => {
                      generatingRef.current = undefined;
                      setGenerating(undefined);
                    });
                  },
                }}
                save={canEdit ? {
                  busy: savingLocale === locale.locale,
                  disabled: generating === locale.locale || (draft === undefined && showingHold) || text === stored || !hasEditorText(text),
                  onSave: async () => {
                    setSavingLocale(locale.locale);
                    setError(undefined);
                    try {
                      const value = JSON.parse(text) as unknown;
                      if (locale.revision === undefined) await saved.onCreate(locale.locale, value);
                      else await saved.onSave(locale.locale, value, locale.revision);
                      setHeld((current) => ({ ...current, [locale.locale]: text }));
                      setDrafts((current) => {
                        if (current[locale.locale] === undefined) return current;
                        const next = { ...current };
                        delete next[locale.locale];
                        return next;
                      });
                      toast.success(t("Saved {locale}.", { locale: locale.locale }));
                    } catch (cause) {
                      const message = cause instanceof Error ? t(cause.message) : t("Save failed");
                      setError(message);
                      toast.error(message);
                    } finally {
                      setSavingLocale(undefined);
                    }
                  },
                } : undefined}
              />
            );
          })}
          {error ? <p className="text-sm text-destructive">{t(error)}</p> : null}
        </>
      )}
    </PageSheet>
  );
}

function LocaleDraft({
  locale,
  sourceLocale,
  status,
  text,
  expandSignal = 0,
  onChange,
  note,
  emptyTitle,
  generate,
  save,
}: Readonly<{
  locale: string;
  sourceLocale: boolean;
  status?: string;
  text: string;
  expandSignal?: number;
  onChange?: (value: string) => void;
  note?: string;
  emptyTitle?: string;
  generate?: { busy: boolean; disabled: boolean; onGenerate: () => void };
  save?: { busy: boolean; disabled: boolean; onSave: () => Promise<void> };
}>) {
  const [expanded, setExpanded] = useState(expandSignal > 0);
  const [seenExpand, setSeenExpand] = useState(expandSignal);
  if (expandSignal !== seenExpand) {
    setSeenExpand(expandSignal);
    setExpanded(expandSignal > seenExpand);
  }
  const editable = Boolean(onChange);
  const generateLabel = generate?.busy
    ? t("Translating {locale}", { locale })
    : t("Translate {locale}", { locale });
  return (
    <Collapsible open={expanded} onOpenChange={setExpanded}>
      <div className="flex w-full items-center gap-2 py-3">
        <CollapsibleTrigger type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <span className="flex-1 text-sm font-medium">
            {locale}
            {sourceLocale ? <span className="font-normal text-muted-foreground"> {t("(source)")}</span> : null}
          </span>
          {status ? <Badge variant={status === "Translated" ? "default" : status === "Expired" ? "secondary" : "outline"}>{t(status)}</Badge> : null}
        </CollapsibleTrigger>
        {expanded && save ? (
          <Button type="button" size="xs" disabled={save.busy || save.disabled} onClick={() => void save.onSave()}>
            {save.busy ? t("Saving...") : t("Save")}
          </Button>
        ) : null}
        {generate ? (
          <LabelIconTooltip label={generateLabel}>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              disabled={generate.busy || generate.disabled}
              aria-label={generateLabel}
              aria-busy={generate.busy}
              onClick={(event) => {
                event.stopPropagation();
                generate.onGenerate();
              }}
            >
              {generate.busy ? <Spinner /> : <Sparkles />}
            </Button>
          </LabelIconTooltip>
        ) : null}
        <CollapsibleTrigger type="button" className="group" aria-label={expanded ? t("Collapse {locale}", { locale: locale }) : t("Expand {locale}", { locale: locale })}>
          <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        {expanded ? (
          <div className="flex flex-col gap-2 pb-3">
            {sourceLocale || editable || hasEditorText(text) ? (
              <CodeEditor
                value={text}
                language="json"
                mode={editable ? "edit" : "readonly"}
                minHeight={160}
                onChange={onChange}
              />
            ) : (
              <TranslationEmptyState
                className="flex-none py-6 md:py-8"
                title={emptyTitle ? t(emptyTitle) : t("No translation")}
                description={note ? t(note) : t("Waiting for translation.")}
              />
            )}
            {note && (sourceLocale || editable || hasEditorText(text)) ? (
              <p className="text-sm text-muted-foreground">{t(note)}</p>
            ) : null}
          </div>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

function TranslationEmptyState({
  className,
  description,
  title,
}: Readonly<{
  className?: string;
  description: ReactNode;
  title: ReactNode;
}>) {
  return (
    <Empty className={cn("border-none", className)}>
      <EmptyHeader>
        <EmptyMedia variant="icon"><Languages /></EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function withWorkError(locale: TranslationSavedLocale, note: string) {
  const text = t(note);
  return locale.work?.lastError ? `${text} ${t(locale.work.lastError)}` : text;
}

function localeEditable(locale: TranslationSavedLocale) {
  return !locale.translating && finishedStatuses.has(locale.status) && locale.revision !== undefined;
}

function localeEmptyTitle(locale: TranslationSavedLocale) {
  if (locale.translating) return msg("In progress");
  if (locale.work?.state === "queued" || locale.work?.state === "running") return msg("Queued");
  if (locale.work?.state === "retry_wait") return msg("Waiting to retry");
  if (locale.work?.state === "failed") return "Failed";
  if (locale.status === "expired") return msg("Expired");
  return msg("Not translated");
}

function localeNote(locale: TranslationSavedLocale, hasText: boolean) {
  if (locale.translating) return msg("Translation is in progress.");
  if (locale.work?.state === "queued" || locale.work?.state === "running") return withWorkError(locale, msg("This language is queued."));
  if (locale.work?.state === "retry_wait") return withWorkError(locale, msg("This language will be tried again."));
  if (locale.work?.state === "failed") return withWorkError(locale, msg("Translation failed."));
  if (locale.status === "expired") return msg("This translation is for another source version.");
  if (!hasText) return msg("Not translated yet.");
  return msg("This language is not translated for the current version.");
}
