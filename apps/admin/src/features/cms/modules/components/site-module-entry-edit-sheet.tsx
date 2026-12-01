import { trackEntryPropertySave } from "../lib/entry-property-operation";
import { useTabsAgent } from "@admin/common/agent/tabs";
import { operationFailure, type OperationControl, type OperationResult } from "@admin/common/agent/operations";
import { AppForm } from "@admin/common/form/form";
import { templateSelectControls } from "../../form/cms-feature-form-controls";
import type { TemplateSelectFieldProps } from "../../theme/components/template-select-control";
import { sameFormObjectDraftValue } from "@admin/common/form/form-draft-merge";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { cmsModuleKindHasPages } from "../../contract/module-kind.ts";
import { cmsRecordStatuses, type CmsRecordStatus } from "../../contract/record-status.ts";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { Button } from "@admin/common/ui/button";
import { SheetView } from "@admin/common/ui/sheet-view";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { copyTextToClipboard } from "@admin/common/utils/clipboard";
import {
  buildFixedPropertyDefaults,
  buildFixedPropertyChanges,
  buildCustomPropertyFields,
  useCmsFormTypeRegistry,
  CustomPropertyValueForm,
  validateCustomPropertyValues,
  type CustomPropertyFormValues,
} from "../../form";
import { hasModuleReference } from "../../form/custom-property-value-form";
import type { FieldDefinitionRow } from "../../field/lib/field-definition";
import {
  normalizeCmsRouteKey,
  pageRouteFieldDescription,
  pageRouteKeyError,
  type SiteModuleRow,
} from "../lib/site-module";
import { formatModuleReference } from "../../form/editor-document";
import { PageSeoForm } from "../../seo/components/page-seo-form";
import { moduleEntryOptionsKey } from "../../form/module-entry-selector/module-entry-query-keys";
import { queryModuleEntryOptions } from "../../form/module-entry-selector/module-entry-selector-api";
import type { SiteModuleEntryRow } from "./site-module-entry-columns";
import { cmsEntryApi } from "@admin/api/modules/cms-entry";
import { invalidateResolveCache } from "@admin/common/query/resolve-cached";
import { forgetSiteModules, siteModulesQueryPrefix } from "../lib/site-modules";
import { t, msg, useExactUiText } from "@admin/common/i18n";

type ParentEntryValue = {
  id: string;
  reference: `module.${string}`;
} | null;

type EntryValues = {
  parentEntryId: ParentEntryValue;
  status: CmsRecordStatus;
  routeKey: string;
  templateKey: string;
  remark: string;
};

function entrySchema(
  pageModule: boolean,
  routePrefix: string,
  templateOptions: TemplateSelectFieldProps["options"],
  currentTemplateKey: string | undefined,
) {
  return z.object({
    parentEntryId: z.preprocess(
      (value) => (value && typeof value === "object" ? value : null),
      z
        .object({
          id: z.string().min(1),
          reference: z.custom<`module.${string}`>(
            (value) => typeof value === "string" && value.startsWith("module."),
          ),
        })
        .nullable(),
    ),
    status: z.enum(cmsRecordStatuses),
    routeKey: z
      .string()
      .trim()
      .max(255)
      .superRefine((value, context) => {
        if (!pageModule) return;
        const message = pageRouteKeyError(value, routePrefix);
        if (!message) return;
        context.addIssue({ code: "custom", message });
      }),
    templateKey: pageModule
      ? z.string().trim().min(1, msg("Template is required")).refine(
          (key) => !key || key === currentTemplateKey || templateOptions.some((option) => option.key === key),
          msg("Choose a template from the published theme."),
        )
      : z.string(),
    remark: z.string().trim().max(500),
  });
}

const sheetTabTriggerClassName =
  "h-auto w-full min-w-0 whitespace-normal px-1.5 py-1.5 text-center leading-snug";

const actions = (editing: boolean): AppFormAction<EntryValues>[] => [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  {
    key: "submit",
    label: editing ? msg("Save entry") : "Create entry",
    type: "submit",
  },
];

const customDraftActions: AppFormAction<CustomPropertyFormValues>[] = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  { key: "submit", label: "Create entry", type: "submit" },
];

const emptyTemplateField: TemplateSelectFieldProps = { options: [], seeds: [] };

type SiteModuleEntrySheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  module: SiteModuleRow;
  entry?: SiteModuleEntryRow;
  definitions: readonly FieldDefinitionRow[];
  definitionsLoading?: boolean;
  definitionsError?: unknown;
  onRetryDefinitions?: () => void;
  modules: readonly SiteModuleRow[];
  templateField?: TemplateSelectFieldProps;
  initialParentEntryId?: string;
  onNeedProperties?: () => void;
  onCreated: (entry: SiteModuleEntryRow) => void;
};

export function SiteModuleEntrySheet({
  open,
  onOpenChange,
  module,
  entry,
  definitions,
  definitionsLoading = false,
  definitionsError,
  onRetryDefinitions,
  modules,
  templateField = emptyTemplateField,
  initialParentEntryId,
  onNeedProperties,
  onCreated,
}: SiteModuleEntrySheetProps) {
  const exactText = useExactUiText();
  const cmsFormTypes = useCmsFormTypeRegistry();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState("basic");
  const parentReferenceKey = module.parentKey?.trim() || null;
  const parentOwner = parentReferenceKey
    ? modules.find((candidate) => candidate.key === parentReferenceKey)
    : undefined;
  const storedParentQuery = useQuery({
    queryKey: [
      "cms",
      "site-module-entries",
      parentOwner?.id,
      "parent",
      entry?.parentEntryId,
    ],
    queryFn: () =>
      queryModuleEntryOptions({
        moduleId: parentOwner!.id,
        entryIds: [entry!.parentEntryId!],
        page: 1,
        pageSize: 1,
      }),
    enabled: open && Boolean(parentOwner) && Boolean(entry?.parentEntryId),
  });
  const storedParentListed = Boolean(
    storedParentQuery.data?.items.some(
      (candidate) => candidate.id === entry?.parentEntryId,
    ),
  );
  const pageModule = cmsModuleKindHasPages(module.type);
  const defaults = useMemo<EntryValues>(
    () => ({
      parentEntryId: parentEntryValue(entry ? entry.parentEntryId : initialParentEntryId, parentReferenceKey),
      status: entry?.status === "inactive" ? "inactive" : "active",
      routeKey: entry?.page?.routeKey ?? "",
      templateKey: entry?.page?.templateKey || module.defaultTemplateKey || "",
      remark: entry?.remark ?? "",
    }),
    [entry, initialParentEntryId, module.defaultTemplateKey, module.key, parentReferenceKey],
  );
  const [basicDraft, setBasicDraft] = useState<EntryValues>(defaults);
  const draftSource = `${entry?.id ?? "create"}:${entry?.revision ?? 0}:${entry?.parentEntryId ?? ""}:${parentReferenceKey ?? ""}:${entry?.page?.routeKey ?? ""}:${entry?.page?.templateKey ?? ""}:${entry?.remark ?? ""}`;
  const [draftSourceKey, setDraftSourceKey] = useState(draftSource);
  if (draftSourceKey !== draftSource) {
    setDraftSourceKey(draftSource);
    setBasicDraft(defaults);
  }
  const parentDraft = draftSourceKey === draftSource ? basicDraft : defaults;
  const basicDraftState = useRef({ entryId: entry?.id, dirty: false });
  useLayoutEffect(() => {
    basicDraftState.current = { entryId: entry?.id, dirty: !sameFormObjectDraftValue(parentDraft, defaults) };
  }, [defaults, entry?.id, parentDraft]);
  const holdingStoredParent =
    Boolean(entry?.parentEntryId) &&
    (parentDraft.parentEntryId?.id || null) === entry?.parentEntryId;
  const schema = useMemo(
    () => entrySchema(pageModule, module.routePrefix, templateField.options, entry?.page?.templateKey),
    [entry?.page?.templateKey, module.routePrefix, pageModule, templateField.options],
  );
  const fields = useMemo<FormFieldSchema<EntryValues>[]>(
    () => [
      ...(entry
        ? [
            {
              label: msg("Entry id"),
              type: "display" as const,
              description: msg("Fixed for this entry."),
              props: {
                content: <EntryKeyValue value={entry.id} />,
              },
            },
          ]
        : []),
      ...(parentReferenceKey
        ? [
            {
              name: "parentEntryId" as const,
              label: "Parent entry",
              type: "cms-module" as const,
              props: {
                reference: parentReferenceKey,
                multiple: false,
              },
              description: parentEntryDescription({
                parentModule: Boolean(parentOwner),
                parentModuleKey: parentReferenceKey,
                holdingStoredParent,
                loadError:
                  storedParentQuery.isError && storedParentQuery.data === undefined,
                loaded: storedParentQuery.data !== undefined,
                storedParentListed,
              }),
            },
          ]
        : []),
      ...(pageModule
        ? [
            {
              name: "routeKey" as const,
              label: "Path",
              type: "input" as const,
              placeholder: "/hello-world",
              disabled: entry?.page?.fullPath === "/",
              description: entry?.page?.fullPath === "/"
                ? msg("The home page path stays /.")
                : pageRouteFieldDescription(
                    module.routePrefix,
                    parentDraft.routeKey,
                    entry?.id,
                  ),
            },
            {
              name: "templateKey" as const,
              label: "Template",
              type: "template-select" as const,
              required: true,
              agentInput: templateField.options.length ? z.enum(templateField.options.map(({ key }) => key)) : undefined,
              props: templateField,
              description: msg("Defaults to the module template."),
            },
          ]
        : []),
      {
        name: "remark" as const,
        label: "Remark",
        type: "textarea" as const,
        placeholder: msg("Internal note"),
      },
      {
        name: "status",
        label: "Status",
        type: "select",
        required: true,
        options: [
          { label: "Active", value: "active" },
          { label: "Inactive", value: "inactive" },
        ],
      },
    ],
    [
      entry,
      holdingStoredParent,
      module.routePrefix,
      pageModule,
      parentDraft.routeKey,
      parentOwner,
      parentReferenceKey,
      storedParentListed,
      storedParentQuery.data,
      storedParentQuery.isError,
      templateField,
    ],
  );
  const moduleKeysById = useMemo(
    () => new Map(modules.map((candidate) => [candidate.id, candidate.key])),
    [modules],
  );
  const entryDefinitions = useMemo(
    () =>
      definitions.filter(
        (definition) =>
          definition.ownerId === module.id &&
          definition.targetType === "siteModuleEntry" &&
          definition.status === "active",
      ),
    [definitions, module],
  );
  const customDraftDefaults = useMemo(
    () => buildFixedPropertyDefaults(entryDefinitions, {}, { usePointDefaults: true }),
    [entryDefinitions],
  );
  const unavailableDraftDefinitions = useMemo(
    () => entryDefinitions.filter((definition) => !hasModuleReference(definition, moduleKeysById)),
    [entryDefinitions, moduleKeysById],
  );
  const customDraftFields = useMemo(
    () => entry ? [] : buildCustomPropertyFields(entryDefinitions.filter((definition) => hasModuleReference(definition, moduleKeysById)), moduleKeysById, cmsFormTypes),
    [cmsFormTypes, entry, entryDefinitions, moduleKeysById],
  );
  const [editedCustomDraft, setCustomDraft] = useState<CustomPropertyFormValues>();
  const customDraft = editedCustomDraft ?? customDraftDefaults;
  const [draftEntryId, setDraftEntryId] = useState<string>();
  const [draftValues, setDraftValues] = useState<CustomPropertyFormValues>();
  const [propertySavePending, setPropertySavePending] = useState(false);
  const [closeAfterCreate, setCloseAfterCreate] = useState(false);
  const [propertyOperation, setPropertyOperation] = useState<ReturnType<typeof trackEntryPropertySave>>();
  const propertyOperationRef = useRef<typeof propertyOperation>(undefined);
  const detailRefresh = useRef<AbortController | undefined>(undefined);
  const editorMounted = useRef(false);
  useLayoutEffect(() => {
    if (!open) return;
    editorMounted.current = true;
    return () => {
      editorMounted.current = false;
      detailRefresh.current?.abort();
      propertyOperationRef.current?.leaveEditor();
    };
  }, [open]);
  const mutation = useMutation({
    networkMode: entry ? undefined : "always",
    mutationFn: async ({ values, properties, report }: {
      values: EntryValues;
      properties?: CustomPropertyFormValues;
      report: OperationControl["report"];
    }) => {
      const parentEntryId = values.parentEntryId?.id || null;
      const keepStoredParent =
        Boolean(entry?.parentEntryId) &&
        parentEntryId === entry?.parentEntryId &&
        !storedParentListed;
      const page = pagePayload(pageModule, values, module.routePrefix);
      if (entry) {
        const updated = await cmsEntryApi.update({ entryId: entry.id,
          expectedRevision: entry.revision,
          remark: values.remark.trim() || null,
          ...(parentReferenceKey && !keepStoredParent ? { parentEntryId } : {}),
          ...(page ? { page } : {}),
          status: values.status,
        });
        report({ outcome: "saved", data: { entryId: updated.id, revision: updated.revision } });
        return updated;
      }
      const created = await cmsEntryApi.create({
        moduleId: module.id,
        requestId: crypto.randomUUID(),
        parentEntryId,
        remark: values.remark.trim() || null,
        placement: "first",
        status: values.status,
        ...(page ? { page } : {}),
      });
      reportCreated(created, properties, report);
      return created;
    },
    onSuccess: async (response, { properties }) => {
      if (editorMounted.current) onCreated(response);
      if (entry) {
        toast.success(t("Entry updated"));
      } else {
        if (editorMounted.current && properties) {
          setDraftEntryId(response.id);
          setDraftValues(properties);
          onNeedProperties?.();
        }
        if (editorMounted.current) setActiveTab(properties ? "properties" : "basic");
        toast.success(t("Entry created"));
      }
      await invalidateResolveCache(queryClient, ["cms-entry"]);
      await queryClient.invalidateQueries({
        queryKey: moduleEntryOptionsKey(module.id),
      });
      await queryClient.invalidateQueries({
        queryKey: ["cms", "site-module-entries", module.id],
      });
      if (!entry) {
        forgetSiteModules(module.siteId);
        await queryClient.invalidateQueries({
          queryKey: siteModulesQueryPrefix(module.siteId),
        });
      }
    },
    onError: (error) => {
      toast.error(error instanceof Error ? t(error.message) : t("Failed to save entry"));
    },
  });
  useEffect(() => {
    if (definitionsError && propertyOperation && draftEntryId) {
      propertyOperation.complete(operationFailure(definitionsError, false));
      setPropertySavePending(false);
    }
  }, [definitionsError, draftEntryId, propertyOperation]);
  const showSeo = Boolean(entry?.page?.id);
  const tab = !showSeo && activeTab === "seo" ? "basic" : activeTab;
  const entryKey = entry?.id ?? "create";
  const [seenEntryKey, setSeenEntryKey] = useState(entryKey);
  const [seenProperties, setSeenProperties] = useState(false);
  const [seenSeo, setSeenSeo] = useState(false);
  if (seenEntryKey !== entryKey) {
    setSeenEntryKey(entryKey);
    setSeenProperties(false);
    setSeenSeo(false);
  }
  function selectTab(next: string) {
    setActiveTab(next);
    if (next === "properties") {
      setSeenProperties(true);
      onNeedProperties?.();
    }
    if (next === "seo") setSeenSeo(true);
  }
  const basic = (
    <AppForm<EntryValues>
      key={`${entry?.id ?? "create"}-${entry?.revision ?? 0}`}
      schema={schema}
      defaultValues={defaults}
      fields={fields}
      controls={templateSelectControls.controls}
      actions={actions(Boolean(entry))}
      agent={{
        label: "Entry basics", tab: "basic", enabled: tab === "basic", validate: true,
        issues: entry ? undefined : () => entryPropertyIssues(customDraft),
        operation: entryOperation((values: EntryValues, control) => saveEntry(values, customDraft, control)),
      }}
      disabled={mutation.isPending || (!entry && definitionsLoading)}
      layout={{ columns: 1, maxWidth: "sm", align: "center" }}
      onValuesChange={(next) => {
        basicDraftState.current = { entryId: entry?.id, dirty: !sameFormObjectDraftValue(next, defaults) };
        setBasicDraft(next);
      }}
    />
  );
  return (
    <SheetView
      open={open}
      onOpenChange={onOpenChange}
      agentClose={{
        afterSave: closeAfterCreate,
        blocked: () => mutation.isPending || propertySavePending ? "form_busy"
          : draftEntryId ? "unsaved_form_draft" : undefined,
      }}
      title={entry ? t("Edit entry") : t("Create entry")}
      description={t("This entry belongs to {key}.", { key: module.key })}
    >
      <EntryEditorTabsAgent tab={tab} showSeo={showSeo} busy={mutation.isPending} selectTab={selectTab} />
      <Tabs value={tab} onValueChange={selectTab}>
        <TabsList className={showSeo ? "mb-4 grid h-auto w-full grid-cols-3" : "mb-4 grid w-full grid-cols-2"}>
          <TabsTrigger className={showSeo ? sheetTabTriggerClassName : "w-full"} value="basic">
            {t("Basic")}</TabsTrigger>
          <TabsTrigger className={showSeo ? sheetTabTriggerClassName : "w-full"} value="properties">
            {t("Properties")}</TabsTrigger>
          {showSeo ? (
            <TabsTrigger className={sheetTabTriggerClassName} value="seo">
              {t("SEO")}</TabsTrigger>
          ) : null}
        </TabsList>
        <TabsContent forceMount className="data-[state=inactive]:hidden" value="basic">{basic}</TabsContent>
        {showSeo && entry?.page && (seenSeo || tab === "seo") ? (
          <TabsContent forceMount className="data-[state=inactive]:hidden" value="seo">
            <PageSeoForm siteId={module.siteId} moduleId={module.id} pageId={entry.page.id} agentEnabled={tab === "seo"} />
          </TabsContent>
        ) : null}
        {(seenProperties || tab === "properties" || (draftEntryId && draftEntryId === entry?.id)) ? <TabsContent forceMount className="data-[state=inactive]:hidden" value="properties">
          {definitionsLoading ? <p className="text-sm text-muted-foreground">{t("Loading...")}</p>
          : definitionsError ? (
            <div className="space-y-2 p-4">
              <p className="text-sm text-destructive">{t("Entry properties could not be loaded.")}</p>
              {onRetryDefinitions && <Button type="button" variant="outline" onClick={onRetryDefinitions}>{t("Try again")}</Button>}
            </div>
          ) : entry ? (
            <CustomPropertyValueForm
              siteId={module.siteId}
              definitionOwnerId={module.id}
              valueOwnerType="siteModuleEntry"
              valueOwnerId={entry.id}
              definitions={definitions}
              moduleKeysById={moduleKeysById}
              draftValues={draftEntryId === entry.id ? draftValues : undefined}
              agentEnabled={tab === "properties"}
              onDraftStart={draftEntryId === entry.id ? propertyOperation?.start : undefined}
              onDraftResult={draftEntryId === entry.id ? (result) => {
                propertyOperation?.complete(result);
                setPropertySavePending(false);
              } : undefined}
              onDraftSaved={() => {
                if (!editorMounted.current) return;
                setDraftValues(undefined);
                setDraftEntryId(undefined);
                setCloseAfterCreate(true);
              }}
              onSaved={async () => {
                void invalidateResolveCache(queryClient, ["cms-entry"]);
                await queryClient.invalidateQueries({ queryKey: ["cms", "site-module-entries", module.id] });
                if (!editorMounted.current) return;
                const refresh = refreshEntryDetails(entry.id);
                if (draftEntryId !== entry.id) await refresh;
              }}
            />
          ) : unavailableDraftDefinitions.length ? (
            <p className="px-4 pb-2 text-sm text-muted-foreground">
              {unavailableDraftDefinitions.map((definition) => exactText(definition.label)).join(", ")} {t("cannot be edited until the referenced module is available. Existing values stay unchanged.")}
            </p>
          ) : entryDefinitions.length ? (
            <AppForm<CustomPropertyFormValues>
              key={`create-${module.id}-${entryDefinitions.map((definition) => definition.key).join("-")}`}
              defaultValues={customDraftDefaults}
              fields={customDraftFields}
              actions={customDraftActions}
              actionsClassName="bg-background py-4"
              disabled={mutation.isPending}
              layout={{ columns: 1, maxWidth: "md", align: "center" }}
              onValidate={({ values }) =>
                validateCustomPropertyValues(entryDefinitions, values)
              }
              onValuesChange={setCustomDraft}
              agent={{
                label: "New entry properties", tab: "properties", enabled: tab === "properties", validate: true,
                operation: entryOperation((values: CustomPropertyFormValues, control) =>
                  basicDraft ? saveEntry(basicDraft, values, control) : Promise.resolve({
                    outcome: "validation_failed",
                    issues: [{ message: "Open the Basic tab and complete the entry details first." }],
                  })),
              }}
            />
          ) : (
            <div className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
              {t("No entry fields are configured for this module.")}</div>
          )}
        </TabsContent> : null}
      </Tabs>
    </SheetView>
  );

  async function refreshEntryDetails(entryId: string) {
    detailRefresh.current?.abort();
    const controller = new AbortController();
    detailRefresh.current = controller;
    try {
      const saved = await cmsEntryApi.read({ entryId }, controller.signal);
      const current = basicDraftState.current;
      if (!controller.signal.aborted && current.entryId === saved.id && !current.dirty) onCreated(saved);
    } catch {
      if (!controller.signal.aborted) toast.warning(t("The entry details could not be refreshed."));
    } finally {
      if (detailRefresh.current === controller) detailRefresh.current = undefined;
    }
  }

  function entryOperation<Values>(run: (values: Values, control: OperationControl) => Promise<OperationResult>) {
    return {
      name: entry ? "saveEntry" : "createEntry",
      description: entry ? "Save the basic fields of this entry." : "Create this entry with the current basic and property drafts.",
      affects: entry ? "Entry basics." : "Entry basics and any prepared entry properties.",
      target: { siteId: module.siteId, moduleId: module.id, entryId: entry?.id ?? null },
      run,
    };
  }

  function reportCreated(created: SiteModuleEntryRow, properties: CustomPropertyFormValues | undefined, report: OperationControl["report"]) {
    const data = { entryId: created.id, revision: created.revision };
    if (!properties) {
      report({ outcome: "saved", data });
      return;
    }
    const operation = trackEntryPropertySave(created, report);
    if (!editorMounted.current) {
      operation.leaveEditor();
      return;
    }
    propertyOperationRef.current = operation;
    setPropertyOperation(operation);
    setPropertySavePending(true);
  }

  function entryPropertyIssues(properties: CustomPropertyFormValues) {
    if (definitionsLoading || definitionsError || unavailableDraftDefinitions.length) {
      return [{ tab: "properties", message: definitionsError
        ? "Property definitions could not be loaded. Retry in the Properties tab."
        : unavailableDraftDefinitions.length ? "Some property definitions refer to an unavailable module."
          : "Wait for property definitions to load." }];
    }
    return validateCustomPropertyValues(entryDefinitions, properties).slice(0, 16).map(({ path, message }) => ({
      field: path, tab: "properties", message,
    }));
  }

  async function saveEntry(basic: EntryValues, properties: CustomPropertyFormValues, control: OperationControl): Promise<OperationResult> {
    if (!control.isCurrent()) return { outcome: "cancelled" };
    let propertiesToSave: CustomPropertyFormValues | undefined;
    if (!entry) {
      const basicResult = schema.safeParse(basic);
      if (!basicResult.success) return { outcome: "validation_failed", issues: basicResult.error.issues.slice(0, 16).map((issue) => ({
        field: issue.path.join("."), tab: "basic", message: issue.message, code: issue.code,
      })) };
      const propertyIssues = entryPropertyIssues(properties);
      if (propertyIssues.length) return {
        outcome: definitionsLoading || definitionsError || unavailableDraftDefinitions.length ? "rejected" : "validation_failed",
        issues: propertyIssues,
      };
      if (Object.keys(buildFixedPropertyChanges(entryDefinitions, properties, {})).length) propertiesToSave = properties;
    }
    let outcome: OperationResult | undefined;
    try {
      const report = (result: OperationResult) => { outcome = result; control.report(result); };
      await mutation.mutateAsync({ values: basic, properties: propertiesToSave, report });
    } catch (error) {
      if (!outcome) throw error;
    }
    if (!entry && outcome?.outcome === "saved" && editorMounted.current) setCloseAfterCreate(true);
    return outcome ?? operationFailure(undefined);
  }
}

function EntryEditorTabsAgent({ tab, showSeo, busy, selectTab }: {
  tab: string; showSeo: boolean; busy: boolean; selectTab: (value: string) => void;
}) {
  useTabsAgent({ value: tab, tabs: showSeo ? ["basic", "properties", "seo"] : ["basic", "properties"], onChange: selectTab, busy });
  return null;
}

function EntryKeyValue({ value }: { value: string }) {
  return (
    <span className="flex w-full min-w-0 items-center justify-between gap-3">
      <span className="min-w-0 truncate font-mono">{value}</span>
      <Button
        type="button"
        variant="outline"
        size="xs"
        onClick={() => {
          void copyTextToClipboard(value)
            .then(() => toast.success(t("Entry id copied")))
            .catch((error: unknown) =>
              toast.error(
                error instanceof Error ? t(error.message) : t("Failed to copy entry id"),
              ),
            );
        }}
      >
        <Copy />
        {t("Copy")}</Button>
    </span>
  );
}

function parentEntryDescription(input: {
  parentModule: boolean;
  parentModuleKey: string;
  holdingStoredParent: boolean;
  loadError: boolean;
  loaded: boolean;
  storedParentListed: boolean;
}) {
  if (!input.parentModule)
    return t("Parent module {key} is not available.", { key: input.parentModuleKey });
  if (input.holdingStoredParent && input.loadError)
    return t("The current parent failed to load. Saving keeps it until you choose another entry or no parent.");
  if (
    input.holdingStoredParent &&
    input.loaded &&
    !input.storedParentListed
  )
    return t("The current parent is not an entry in {key}. Saving keeps it until you choose another entry or no parent.", { key: input.parentModuleKey });
  return t("Choose an entry from {key}.", { key: input.parentModuleKey });
}

function parentEntryValue(
  id: string | null | undefined,
  moduleKey: string | null | undefined,
): ParentEntryValue {
  if (!id || !moduleKey) return null;
  return { id, reference: formatModuleReference(moduleKey) };
}

function pagePayload(
  pageModule: boolean,
  values: EntryValues,
  routePrefix: string,
) {
  if (!pageModule) return undefined;
  const message = pageRouteKeyError(values.routeKey, routePrefix);
  if (message) throw new Error(message);
  const routeKey = values.routeKey.trim();
  return {
    routeKey: routeKey ? normalizeCmsRouteKey(routeKey) : "",
    templateKey: values.templateKey.trim(),
  };
}
