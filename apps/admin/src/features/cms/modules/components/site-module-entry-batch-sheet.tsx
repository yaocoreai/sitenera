import { useTabsAgent } from "@admin/common/agent/tabs";
import type { OperationControl, OperationResult } from "@admin/common/agent/operations";
import { AppForm } from "@admin/common/form/form";
import { useCallback, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useFormContext, type UseFormReturn } from "react-hook-form";
import { toast } from "sonner";
import { cmsModuleKindHasPages } from "../../contract/module-kind.ts";
import { formatAssetReference, formatModuleReference } from "../../contract/resource-ref.ts";
import { useAccess } from "@admin/common/access";
import type { AppFormAction, AppFormValidationIssue, FormFieldOption, FormFieldSchema, FormObjectValue } from "@admin/common/form/types";
import { SheetView } from "@admin/common/ui/sheet-view";
import { Tabs, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import {
  buildCustomPropertyFields,
  buildFixedPropertyDefaults,
  useCmsFormTypeRegistry,
  validateCustomPropertyValues,
  type ModuleEntryOption,
} from "../../form";
import { hasModuleReference } from "../../form/custom-property-value-form";
import type { FieldDefinitionRow } from "../../field/lib/field-definition";
import type { SiteModuleRow } from "../lib/site-module";
import { changedBatchSeo, changedBatchValues, type BatchSeoFormLocale, type EntryBatchPatch } from "../lib/site-module-entry-batch";
import { cmsEntryApi } from "@admin/api/modules/cms-entry";
import { cmsFieldApi } from "@admin/api/modules/cms-field";
import { cmsApi } from "@admin/api/modules/cms";
import type { CmsSeoLocale } from "@admin/api/modules/cms-seo";
import { useCmsSite } from "../../site/site-state";
import { SEO_TEMPLATE_UPDATE_ACTION, stringifySeoContent } from "../../seo/lib/seo-template";
import { seoRecipeFieldProps } from "../../seo/lib/seo-form";
import { SeoRecipeJsonActions } from "../../seo/components/site-template-json-actions";
import { PageSeoGenerateButton, generatePageSeoCopy, type PageSeoLocaleDraft } from "../../seo/components/page-seo-generate-button";
import { useThemeSettingLoad } from "../../theme/components/theme-setting-texts";
import { t, UiTextProvider, useUiTextSources, msg, useExactUiText } from "@admin/common/i18n";
import { languageDisplayLabel } from "@admin/common/utils/languages";

type ParentEntryValue = { id: string; reference: `module.${string}` } | null;

type BatchTab = "basic" | "properties" | "seo";

interface BatchFormValues {
  batchParent: ParentEntryValue;
  batchTemplate: string;
  batchRemark: string;
  batchStatus: string;
  batchSeoInclude: boolean;
  batchSeoNoindex: boolean;
  batchSeoRecipe: string;
  batchSeoLocales: BatchSeoFormLocale[];
  [key: string]: unknown;
}

const sheetTabTriggerClassName = "h-auto w-full min-w-0 whitespace-normal px-1.5 py-1.5 text-center leading-snug";

const actions: AppFormAction<BatchFormValues>[] = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  { key: "submit", label: msg("Update entries"), type: "submit", loadingLabel: "Updating..." },
];

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  module: SiteModuleRow;
  definitions: readonly FieldDefinitionRow[];
  modules: readonly SiteModuleRow[];
  templateOptions?: FormFieldOption[];
  templateNames?: Readonly<Record<string, string>>;
  entries: readonly ModuleEntryOption[];
  onApply: (patch: EntryBatchPatch, control: OperationControl) => Promise<OperationResult>;
};

export function SiteModuleEntryBatchSheet(props: Props) {
  const parentSources = useUiTextSources();
  const load = useThemeSettingLoad();
  if (parentSources && parentSources.size > 0) return <SiteModuleEntryBatchSheetBody {...props} />;
  if (load.status !== "ready") {
    return (
      <SheetView open={props.open} onOpenChange={props.onOpenChange} title={t("Batch update")} isLoading>
        {null}
      </SheetView>
    );
  }
  return (
    <UiTextProvider texts={load.texts}>
      <SiteModuleEntryBatchSheetBody {...props} />
    </UiTextProvider>
  );
}

function SiteModuleEntryBatchSheetBody({
  open,
  onOpenChange,
  module,
  definitions,
  modules,
  templateOptions = [],
  templateNames = {},
  entries,
  onApply,
}: Props) {
  const confirm = useConfirm();
  const exactText = useExactUiText();
  const cmsFormTypes = useCmsFormTypeRegistry();
  const pageModule = cmsModuleKindHasPages(module.type);
  const parentReferenceKey = module.parentKey?.trim() || null;
  const parentOwner = parentReferenceKey
    ? modules.find((candidate) => candidate.key === parentReferenceKey)
    : undefined;
  const showParent = Boolean(parentReferenceKey && parentOwner);
  const moduleKeysById = useMemo(
    () => new Map(modules.map((candidate) => [candidate.id, candidate.key])),
    [modules],
  );
  const entryDefinitions = useMemo(
    () => definitions.filter((definition) =>
      definition.ownerId === module.id &&
      definition.targetType === "siteModuleEntry" &&
      definition.status === "active",
    ),
    [definitions, module.id],
  );
  const editableDefinitions = useMemo(
    () => entryDefinitions.filter((definition) => hasModuleReference(definition, moduleKeysById)),
    [entryDefinitions, moduleKeysById],
  );
  const unavailableDefinitions = useMemo(
    () => entryDefinitions.filter((definition) => !hasModuleReference(definition, moduleKeysById)),
    [entryDefinitions, moduleKeysById],
  );
  const baselineId = entries[0]?.id ?? "";
  const entryQuery = useQuery({
    queryKey: ["cms", "entry-batch-baseline", baselineId],
    queryFn: () => cmsEntryApi.read({ entryId: baselineId }),
    enabled: Boolean(baselineId),
  });
  const fieldsQuery = useQuery({
    queryKey: ["cms", "fixed-values", "siteModuleEntry", baselineId],
    queryFn: () => cmsFieldApi.read({ ownerType: "siteModuleEntry", ownerId: baselineId }),
    enabled: Boolean(baselineId) && editableDefinitions.length > 0,
  });
  const { canAccessAction } = useAccess();
  const { activeSite } = useCmsSite();
  const canUpdateSeo = canAccessAction(SEO_TEMPLATE_UPDATE_ACTION).allowed;
  const baseline = entryQuery.data;
  const pageId = baseline?.page?.id ?? "";
  const showSeo = pageModule && canUpdateSeo && Boolean(pageId);
  const seoPageQuery = useQuery({
    queryKey: ["cms", "seo", "page", pageId],
    queryFn: () => cmsApi.seo.page.read({ pageId }),
    enabled: showSeo,
  });
  const seoLocalesQuery = useQuery({
    queryKey: ["cms", "seo", "locales", pageId],
    queryFn: () => cmsApi.seo.locale.list({ pageId }),
    enabled: showSeo,
  });
  const seoRecord = seoPageQuery.data;
  const seoMissing = showSeo && seoPageQuery.isSuccess && seoLocalesQuery.isSuccess && !seoRecord;
  const seoReady = !showSeo || (Boolean(activeSite) && Boolean(seoRecord) && seoLocalesQuery.isSuccess);
  const baselineFields = fieldsQuery.data?.fields ?? {};
  const [tab, setTab] = useState<BatchTab>("basic");
  const [generating, setGenerating] = useState(false);
  const generatingRef = useRef(false);
  const openedValuesRef = useRef<BatchFormValues | null>(null);
  const openedFrozenRef = useRef(false);
  const [batchSettled, setBatchSettled] = useState(false);
  const parentNamesRef = useRef(new Map<string, string>());
  const supportedLocales = activeSite?.supportedLocales ?? [];
  const seoKey = showSeo ? JSON.stringify({
    includeInSitemap: seoRecord?.includeInSitemap ?? null,
    noindex: seoRecord?.noindex ?? null,
    content: seoRecord?.content ?? null,
    locales: seoLocalesQuery.data ?? null,
  }) : "";
  const baselineKey = `${baseline?.id ?? ""}:${baseline?.revision ?? ""}:${fieldsQuery.data?.revision ?? ""}:${seoKey}`;
  const baselineKeyRef = useRef(baselineKey);
  if (baselineKeyRef.current !== baselineKey) {
    baselineKeyRef.current = baselineKey;
    openedFrozenRef.current = false;
    openedValuesRef.current = null;
  }
  const registryReady = editableDefinitions.length === 0 || Object.keys(cmsFormTypes.mappers).length > 0;
  const baselineReady = Boolean(baseline) && (editableDefinitions.length === 0 || fieldsQuery.data !== undefined);
  const propertyControls = useMemo(
    () => registryReady && editableDefinitions.length
      ? buildCustomPropertyFields(editableDefinitions, moduleKeysById, cmsFormTypes)
      : [],
    [cmsFormTypes, editableDefinitions, moduleKeysById, registryReady],
  );
  const sourceTitle = entries[0]?.presentation?.title?.trim() ?? "";
  const savedLocales = useMemo(
    () => new Map((seoLocalesQuery.data ?? []).map((item) => [item.locale, item])),
    [seoLocalesQuery.data],
  );
  const runGenerate = useCallback(async (form: UseFormReturn<BatchFormValues>, locales?: readonly string[]) => {
    if (!pageId || generatingRef.current) return;
    generatingRef.current = true;
    setGenerating(true);
    try {
      await generatePageSeoCopy({
        getLocales: () => readSeoLocaleDrafts(form.getValues("batchSeoLocales")),
        setLocales: (locales) => form.setValue("batchSeoLocales", locales, { shouldDirty: true, shouldValidate: true }),
      }, pageId, locales, msg("Language copy generated. Update entries to keep it."));
    } catch (error) {
      toast.error(error instanceof Error ? t(error.message) : t("Language copy could not be generated"));
    } finally {
      generatingRef.current = false;
      setGenerating(false);
    }
  }, [pageId]);
  const fields = useMemo<FormFieldSchema<BatchFormValues>[]>(() => [
    ...basicFields(showParent, parentReferenceKey, pageModule, templateOptions, parentNamesRef).map((field) => showOnTab(field, "basic", tab)),
    ...propertyControls.map((control) => showOnTab(control as FormFieldSchema<BatchFormValues>, "properties", tab)),
    ...(showSeo ? seoFields(runGenerate, generating).map((field) => showOnTab(field, "seo", tab)) : []),
  ], [generating, pageModule, parentReferenceKey, propertyControls, runGenerate, showParent, showSeo, tab, templateOptions]);
  const defaults = useMemo<BatchFormValues>(() => ({
    ...buildFixedPropertyDefaults(editableDefinitions, baselineFields),
    batchParent: parentEntryValue(baseline?.parentEntryId, parentReferenceKey),
    batchTemplate: baseline?.page?.templateKey || module.defaultTemplateKey || "",
    batchRemark: baseline?.remark ?? "",
    batchStatus: baseline?.status === "inactive" ? "inactive" : "active",
    batchSeoInclude: seoRecord?.includeInSitemap ?? true,
    batchSeoNoindex: seoRecord?.noindex ?? false,
    batchSeoRecipe: seoRecord?.content ? stringifySeoContent(seoRecord.content) : "",
    batchSeoLocales: supportedLocales.map((locale) => seoLocaleDefault(locale, savedLocales.get(locale))),
  }), [baseline, baselineFields, editableDefinitions, module.defaultTemplateKey, parentReferenceKey, savedLocales, seoRecord, supportedLocales]);

  function getBatchPatch(values: BatchFormValues) {
    return readBatchPatch(openedValuesRef.current ?? defaults, values, entries, editableDefinitions, showParent, pageModule, showSeo);
  }

  return (
    <SheetView
      open={open}
      onOpenChange={onOpenChange}
      title={t("Batch update")}
      description={t(
        entries.length === 1
          ? msg("Update 1 selected entry. Only fields you change are applied.")
          : sourceTitle
            ? msg("Update {count} selected entries. Values start from {title}. Only fields you change are applied.")
            : msg("Update {count} selected entries. Values start from the first selected entry. Only fields you change are applied."),
        { count: entries.length, title: sourceTitle },
      )}
      isLoading={!registryReady || entryQuery.isLoading || fieldsQuery.isLoading || (showSeo && !seoMissing && !seoReady) || seoPageQuery.isLoading || seoLocalesQuery.isLoading}
      isError={(entryQuery.isError && !baseline) || (fieldsQuery.isError && fieldsQuery.data === undefined) || seoPageQuery.isError || seoLocalesQuery.isError || seoMissing}
      error={entryQuery.error ?? fieldsQuery.error ?? seoPageQuery.error ?? seoLocalesQuery.error ?? (seoMissing ? seoMissingError : null)}
    >
      {baseline && baselineReady && seoReady ? (
      <>
      <BatchEditorTabsAgent tab={tab} showSeo={showSeo} setTab={setTab} />
      <Tabs value={tab} onValueChange={(value) => setTab(value as BatchTab)}>
        <TabsList className={showSeo ? "mb-4 grid h-auto w-full grid-cols-3" : "mb-4 grid w-full grid-cols-2"}>
          <TabsTrigger className={showSeo ? sheetTabTriggerClassName : "w-full"} value="basic">{t("Basic")}</TabsTrigger>
          <TabsTrigger className={showSeo ? sheetTabTriggerClassName : "w-full"} value="properties">{t("Properties")}</TabsTrigger>
          {showSeo ? <TabsTrigger className={sheetTabTriggerClassName} value="seo">{t("SEO")}</TabsTrigger> : null}
        </TabsList>
      </Tabs>
      {tab === "properties" && unavailableDefinitions.length ? (
        <p className="pb-4 text-sm text-muted-foreground">
          {unavailableDefinitions.map((definition) => exactText(definition.label)).join(", ")} {t("cannot be edited until the referenced module is available. Existing values stay unchanged.")}
        </p>
      ) : null}
      {tab === "properties" && editableDefinitions.some((definition) => definition.localized) ? (
        <p className="pb-4 text-sm text-muted-foreground">{t("Localized fields update the source language. Their translations can become stale.")}</p>
      ) : null}
      {tab === "properties" && !propertyControls.length && !unavailableDefinitions.length ? (
        <div className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">{t("No entry fields are configured for this module.")}</div>
      ) : null}
      <div
        onPointerDown={() => { openedFrozenRef.current = true; }}
        onKeyDown={() => { openedFrozenRef.current = true; }}
      >
      <AppForm<BatchFormValues>
        key={`${baseline.id}:${baseline.revision}:${fieldsQuery.data?.revision ?? 0}:${seoKey}`}
        defaultValues={defaults}
        fields={fields}
        actions={actions}
        layout={{ columns: 1, maxWidth: "sm", align: "center" }}
        renderFieldActionBefore={(fieldSchema) =>
          showSeo && "name" in fieldSchema && fieldSchema.name === "batchSeoRecipe" ? (
            <SeoRecipeJsonActions<BatchFormValues>
              disabled={generating}
              siteId={module.siteId}
              moduleId={module.id}
              fieldName="batchSeoRecipe"
            />
          ) : null
        }
        renderFieldAction={(fieldSchema) =>
          showSeo && "name" in fieldSchema && fieldSchema.name === "batchSeoLocales" ? (
            <BatchSeoGenerateButton
              label={t("Generate all languages")}
              disabled={generating}
              pending={generating}
              onGenerate={runGenerate}
            />
          ) : null
        }
        onValuesChange={(values) => {
          if (!openedFrozenRef.current) openedValuesRef.current = structuredClone(values);
        }}
        disabled={batchSettled}
        onValidate={({ values }) => {
          openedFrozenRef.current = true;
          const { issues } = getBatchPatch(values);
          revealIssueTab(issues, tab, setTab);
          return issues;
        }}
        agent={{
          label: "Batch entry update", revision: tab, issueTab: tabForPath,
          beforePatch: () => { openedFrozenRef.current = true; },
          operation: {
            name: "applyBatchUpdate",
            description: "Apply the edited fields to the selected entries after the user confirms in Admin.",
            affects: "Changed fields on the selected CMS entries.",
            target: { siteId: module.siteId, moduleId: module.id, count: entries.length, entryIds: entries.slice(0, 20).map(({ id }) => id) },
            async run(values, control) {
              const { patch, issues } = getBatchPatch(values);
              if (issues.length || !control.isCurrent()) return { outcome: "cancelled" };
              if (!Object.keys(patch).length) return { outcome: "no_changes" };
              control.report({ outcome: "awaiting_confirmation" });
              const accepted = await confirm({
                title: entries.length === 1 ? msg("Update 1 entry?") : t("Update {count} entries?", { count: entries.length }),
                description: t(
                  entries.length === 1
                    ? msg("Update 1 entry. Only these fields change: {changes}.")
                    : msg("Update {count} entries. Only these fields change: {changes}."),
                  { count: entries.length, changes: patchSummary(patch, editableDefinitions, templateNames, exactText, parentNamesRef.current) },
                ),
              }, control.signal);
              if (!accepted || !control.isCurrent()) return { outcome: "cancelled" };
              const result = await onApply(patch, control);
              if (result.outcome === "saved" || result.outcome === "no_changes") onOpenChange(false);
              if (result.outcome === "partial" || result.outcome === "outcome_unknown") setBatchSettled(true);
              return result;
            },
          },
        }}
      />
      </div>
      </>
      ) : null}
    </SheetView>
  );
}

function BatchEditorTabsAgent({ tab, showSeo, setTab }: {
  tab: BatchTab; showSeo: boolean; setTab: (value: BatchTab) => void;
}) {
  useTabsAgent({ value: tab, tabs: showSeo ? ["basic", "properties", "seo"] : ["basic", "properties"],
    onChange: (value) => setTab(value as BatchTab) });
  return null;
}

function readBatchPatch(
  opened: BatchFormValues,
  values: BatchFormValues,
  entries: readonly ModuleEntryOption[],
  definitions: readonly FieldDefinitionRow[],
  includeParent: boolean,
  includePage: boolean,
  includeSeo: boolean,
): { patch: EntryBatchPatch; issues: AppFormValidationIssue<BatchFormValues>[] } {
  const issues: AppFormValidationIssue<BatchFormValues>[] = [];
  const before = batchFormSnapshot(opened, definitions, includeParent, includePage);
  const after = batchFormSnapshot(values, definitions, includeParent, includePage);
  if (includePage && after.templateKey === "" && before.templateKey !== "") {
    issues.push({ path: "batchTemplate", message: msg("Template is required") });
  }
  if (after.remark === undefined && before.remark !== undefined) {
    issues.push({ path: "batchRemark", message: msg("Remark must be 500 characters or less") });
  }
  if (!after.status) issues.push({ path: "batchStatus", message: msg("Status is required") });
  const compared = changedBatchValues(withoutEmptyTemplate(before), withoutEmptyTemplate(after));
  const parentRejected = Boolean(compared.parentEntryId && entries.some((entry) => entry.id === compared.parentEntryId));
  if (parentRejected) issues.push({ path: "batchParent", message: msg("Choose a parent that is not one of the selected entries.") });
  const changedDefinitions = definitions.filter((definition) => compared.properties !== undefined && Object.hasOwn(compared.properties, definition.key));
  if (changedDefinitions.length) {
    issues.push(...validateCustomPropertyValues(changedDefinitions, values).map((issue) => ({
      path: issue.path as AppFormValidationIssue<BatchFormValues>["path"],
      message: issue.message,
    })));
  }
  const seo = includeSeo ? changedBatchSeo(readSeoForm(opened), readSeoForm(values)) : undefined;
  if (seo?.recipeIssue) issues.push({ path: "batchSeoRecipe", message: seo.recipeIssue });
  if (seo?.localeIssues.length) {
    issues.push({
      path: "batchSeoLocales",
      message: seo.localeIssues.map((issue) => t("{language} {field}: {reason}", {
        language: languageDisplayLabel(localeAt(values.batchSeoLocales, issue.index)),
        field: t(seoLocaleFieldLabel(issue.field)),
        reason: t(issue.message),
      })).join("; "),
    });
  }
  const patch: EntryBatchPatch = {
    ...(compared.parentEntryId !== undefined && !parentRejected ? { parentEntryId: compared.parentEntryId } : {}),
    ...(compared.templateKey !== undefined ? { templateKey: compared.templateKey } : {}),
    ...(compared.remark !== undefined ? { remark: compared.remark } : {}),
    ...(compared.status !== undefined ? { status: compared.status } : {}),
    ...(changedDefinitions.length
      ? { properties: Object.fromEntries(changedDefinitions.map((definition) => [definition.key, values[definition.key]])) }
      : {}),
    ...(seo?.patch ? { seo: seo.patch } : {}),
  };
  const hasChange = patch.parentEntryId !== undefined || patch.templateKey !== undefined || patch.remark !== undefined || patch.status !== undefined || patch.properties !== undefined || patch.seo !== undefined;
  if (!issues.length && !hasChange) issues.push({ path: "root", message: msg("Change at least one field to update.") });
  return { patch, issues };
}

function batchFormSnapshot(
  values: BatchFormValues,
  definitions: readonly FieldDefinitionRow[],
  includeParent: boolean,
  includePage: boolean,
) {
  const templateKey = typeof values.batchTemplate === "string" ? values.batchTemplate.trim() : "";
  const remark = typeof values.batchRemark === "string" ? values.batchRemark.trim() : "";
  const status = values.batchStatus === "active" || values.batchStatus === "inactive" ? values.batchStatus : undefined;
  return {
    ...(includeParent ? { parentEntryId: readParentId(values.batchParent) } : {}),
    ...(includePage ? { templateKey } : {}),
    ...(remark.length > 500 ? {} : { remark: remark || null }),
    ...(status ? { status } : {}),
    properties: Object.fromEntries(definitions.map((definition) => [definition.key, values[definition.key]])),
  } as {
    parentEntryId?: string | null;
    templateKey?: string;
    remark?: string | null;
    status?: "active" | "inactive";
    properties: Record<string, unknown>;
  };
}

function withoutEmptyTemplate<T extends { templateKey?: string }>(snapshot: T) {
  if (snapshot.templateKey !== "") return snapshot;
  const next = { ...snapshot };
  delete next.templateKey;
  return next;
}

function parentEntryValue(id: string | null | undefined, moduleKey: string | null): ParentEntryValue {
  if (!id || !moduleKey) return null;
  return { id, reference: formatModuleReference(moduleKey) };
}

function readParentId(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const id = (value as { id?: unknown }).id;
  return typeof id === "string" && id.trim() ? id.trim() : null;
}

function patchSummary(
  patch: EntryBatchPatch,
  definitions: readonly FieldDefinitionRow[],
  templateNames: Readonly<Record<string, string>>,
  exactText: (value: string) => string,
  parentNames: ReadonlyMap<string, string>,
) {
  const parts: string[] = [];
  if (patch.parentEntryId !== undefined) {
    parts.push(patch.parentEntryId
      ? t("Set the parent entry to {name}", { name: parentNames.get(patch.parentEntryId) || patch.parentEntryId })
      : t("Clear the parent entry"));
  }
  if (patch.templateKey !== undefined) {
    const name = templateNames[patch.templateKey];
    parts.push(t("Set the template to {name}", { name: name ? exactText(name) : patch.templateKey }));
  }
  if (patch.remark !== undefined) {
    parts.push(patch.remark
      ? t("Set the remark to {text}", { text: patch.remark })
      : t("Clear the remark"));
  }
  if (patch.status !== undefined) {
    parts.push(t("Set the status to {status}", {
      status: t(patch.status === "active" ? "Active" : "Inactive"),
    }));
  }
  if (patch.properties && Object.keys(patch.properties).length) {
    const names = definitions
      .filter((definition) => Object.hasOwn(patch.properties ?? {}, definition.key))
      .map((definition) => exactText(definition.label));
    parts.push(t("Set properties: {names}", { names: names.join(", ") }));
  }
  if (patch.seo?.includeInSitemap !== undefined) {
    parts.push(t("Set sitemap inclusion to {state}", {
      state: t(patch.seo.includeInSitemap ? "Yes" : "No"),
    }));
  }
  if (patch.seo?.noindex !== undefined) {
    parts.push(t("Set page noindex to {state}", {
      state: t(patch.seo.noindex ? "Yes" : "No"),
    }));
  }
  if (patch.seo?.content !== undefined) parts.push(t(patch.seo.content ? msg("Set the SEO recipe") : msg("Clear the SEO recipe")));
  if (patch.seo?.locales && Object.keys(patch.seo.locales).length) {
    parts.push(t("Set SEO copy: {names}", { names: Object.keys(patch.seo.locales).join(", ") }));
  }
  return parts.join("; ");
}

const seoMissingError = new Error("Page SEO could not be loaded");

function showOnTab<T extends FormFieldSchema<BatchFormValues>>(field: T, tab: BatchTab, active: BatchTab): T {
  if (tab === active) return field;
  return { ...field, wrapperClassName: "hidden", ...("name" in field ? { agentHidden: true } : {}) };
}

function basicFields(
  showParent: boolean,
  parentReferenceKey: string | null,
  pageModule: boolean,
  templateOptions: FormFieldSchema<BatchFormValues>["options"],
  parentNamesRef: { current: Map<string, string> },
): FormFieldSchema<BatchFormValues>[] {
  return [
    ...(showParent
      ? [{
          name: "batchParent" as const,
          label: "Parent entry",
          type: "cms-module" as const,
          description: msg("Clear this to remove the parent on every selected entry."),
          props: {
            reference: parentReferenceKey,
            multiple: false,
            onCommit: (items: readonly ModuleEntryOption[]) => {
              for (const item of items) {
                const title = item.presentation?.title?.trim();
                if (title) parentNamesRef.current.set(item.id, title);
              }
            },
          },
        }]
      : []),
    ...(pageModule
      ? [
          {
            name: "batchTemplate" as const,
            label: "Template",
            type: "cascader" as const,
            options: templateOptions,
            placeholder: msg("Select a template"),
            description: msg("Each entry keeps its own path."),
            props: { clearable: false },
          },
        ]
      : []),
    {
      name: "batchRemark" as const,
      label: "Remark",
      type: "textarea" as const,
      placeholder: msg("Internal note"),
      description: msg("Clear this to remove the remark on every selected entry."),
    },
    {
      name: "batchStatus",
      label: "Status",
      type: "select",
      options: [
        { label: "Active", value: "active" },
        { label: "Inactive", value: "inactive" },
      ],
      props: { clearable: false },
    },
  ];
}

function seoFields(
  runGenerate: (form: UseFormReturn<BatchFormValues>, locales?: readonly string[]) => Promise<void>,
  generating: boolean,
): FormFieldSchema<BatchFormValues>[] {
  return [
    {
      name: "batchSeoInclude",
      label: msg("Include in sitemap"),
      type: "switch",
      description: msg("Turn this off to omit this page from the sitemap."),
    },
    {
      name: "batchSeoNoindex",
      label: msg("Noindex every language"),
      type: "switch",
      description: msg("Noindex this page in every language and keep it out of the sitemap."),
    },
    {
      name: "batchSeoRecipe",
      label: msg("Recipe"),
      type: "code",
      description: msg("Leave empty to use the module or site recipe."),
      placeholder: msg("Leave empty to use the module or site recipe"),
      props: seoRecipeFieldProps,
    },
    {
      name: "batchSeoLocales",
      label: msg("Language copy"),
      type: "array",
      description: msg("Search title, description, keywords, and share image for each language. An empty language is not stored."),
      props: {
        columns: 1,
        sortable: false,
        addable: false,
        copyable: false,
        removable: false,
        itemLabel: "Language",
        emptyStateText: msg("This site has no supported languages."),
        fields: seoLocaleFields,
        summary: seoLocaleSummary,
        summarizeItem: (value: FormObjectValue) => {
          const locale = typeof value.locale === "string" ? value.locale : "";
          const label = languageDisplayLabel(locale);
          return { title: label, breadcrumbLabel: label };
        },
        renderItemAction: (value: FormObjectValue, _index: number, itemDisabled: boolean) => {
          const locale = typeof value.locale === "string" ? value.locale : "";
          if (!locale) return null;
          return (
            <BatchSeoGenerateButton
              label={t("Generate {locale}", { locale: languageDisplayLabel(locale) })}
              disabled={itemDisabled || generating}
              pending={generating}
              locales={[locale]}
              onGenerate={runGenerate}
            />
          );
        },
      } as unknown as Record<string, unknown>,
    },
  ];
}

const seoLocaleFields: FormFieldSchema<FormObjectValue>[] = [
  {
    name: "locale",
    label: "Language",
    type: "display",
    description: msg("Fixed to a language this site supports."),
    props: {
      render: (value: unknown) => languageDisplayLabel(typeof value === "string" ? value : ""),
    },
  },
  { name: "title", label: msg("Search title"), type: "input" },
  { name: "description", label: msg("Search description"), type: "textarea", props: { rows: 3 } },
  {
    name: "keywords",
    label: "Keywords",
    type: "textarea",
    description: msg("Some search engines still read this. Separate words with commas."),
    props: { rows: 3 },
  },
  {
    name: "image",
    label: msg("Share image"),
    type: "cms-asset",
    description: msg("Leave empty to use the entry or site image."),
    props: { resourceType: "image" },
  },
  {
    name: "noindex",
    label: msg("Noindex this language"),
    type: "switch",
    description: msg("Keep this language out of the sitemap and hreflang."),
  },
];

function localeAt(value: unknown, index: number) {
  if (!Array.isArray(value)) return "";
  const item = value[index];
  if (!item || typeof item !== "object") return "";
  const locale = (item as { locale?: unknown }).locale;
  return typeof locale === "string" ? locale : "";
}

function seoLocaleFieldLabel(field: "title" | "description" | "keywords") {
  if (field === "title") return msg("Search title");
  if (field === "description") return msg("Search description");
  return "Keywords";
}

function seoLocaleSummary(value: FormObjectValue) {
  const locale = typeof value.locale === "string" && value.locale ? value.locale : "Language";
  const title = typeof value.title === "string" ? value.title.trim() : "";
  const notes = [title || t("No language copy")];
  if (value.noindex === true) notes.push(t("Noindex"));
  return { title: languageDisplayLabel(locale), description: notes.join(" · ") };
}

function BatchSeoGenerateButton({
  label,
  disabled,
  pending,
  locales,
  onGenerate,
}: Readonly<{
  label: string;
  disabled: boolean;
  pending: boolean;
  locales?: readonly string[];
  onGenerate: (form: UseFormReturn<BatchFormValues>, locales?: readonly string[]) => Promise<void>;
}>) {
  const form = useFormContext<BatchFormValues>();
  return (
    <PageSeoGenerateButton
      label={label}
      disabled={disabled}
      pending={pending}
      onClick={() => void onGenerate(form, locales)}
    />
  );
}

function seoLocaleDefault(locale: string, saved: CmsSeoLocale | undefined): BatchSeoFormLocale {
  const id = saved?.image && typeof saved.image.id === "string" ? saved.image.id.trim() : "";
  const reference = saved?.image && typeof saved.image.reference === "string" ? saved.image.reference.trim() : "";
  return {
    locale,
    title: saved?.title ?? "",
    description: saved?.description ?? "",
    keywords: saved?.keywords ?? "",
    image: id ? { id, reference: reference || formatAssetReference("image") } : null,
    noindex: saved?.noindex ?? false,
  };
}

function readSeoForm(values: BatchFormValues) {
  return {
    includeInSitemap: values.batchSeoInclude !== false,
    noindex: values.batchSeoNoindex === true,
    recipeText: typeof values.batchSeoRecipe === "string" ? values.batchSeoRecipe : "",
    locales: readSeoLocaleDrafts(values.batchSeoLocales),
  };
}

function readSeoLocaleDrafts(value: unknown): PageSeoLocaleDraft[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const record = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const image = record.image && typeof record.image === "object" ? record.image as { id?: unknown; reference?: unknown } : null;
    const id = typeof image?.id === "string" ? image.id.trim() : "";
    const reference = typeof image?.reference === "string" ? image.reference.trim() : "";
    return {
      locale: typeof record.locale === "string" ? record.locale : "",
      title: typeof record.title === "string" ? record.title : "",
      description: typeof record.description === "string" ? record.description : "",
      keywords: typeof record.keywords === "string" ? record.keywords : "",
      image: id ? { id, reference: reference || formatAssetReference("image") } : null,
      noindex: record.noindex === true,
    };
  });
}

function revealIssueTab(
  issues: readonly AppFormValidationIssue<BatchFormValues>[],
  tab: BatchTab,
  setTab: (tab: BatchTab) => void,
) {
  const visible = issues.some((issue) => tabForPath(issue.path) === tab);
  if (visible) return;
  const next = issues.map((issue) => tabForPath(issue.path)).find((item) => item && item !== tab);
  if (next) setTab(next);
}

function tabForPath(path: string | undefined): BatchTab | undefined {
  if (!path || path === "root") return undefined;
  if (path === "batchParent" || path === "batchTemplate" || path === "batchRemark" || path === "batchStatus") return "basic";
  if (path === "batchSeoInclude" || path === "batchSeoNoindex" || path === "batchSeoRecipe" || path.startsWith("batchSeoLocales")) return "seo";
  return "properties";
}
