import { HttpError } from "@admin/api/http/error";
import { operationFailure, type OperationControl, type OperationResult } from "@admin/common/agent/operations";
import { AppForm } from "@admin/common/form/form";
import { t, UiTextProvider, useUiTextSources, useUiText, msg } from "@admin/common/i18n";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Hexagon } from "lucide-react";
import { toast } from "sonner";

import type { AppFormAction, AppFormControlSize } from "@admin/common/form/types";
import { cmsApi } from "@admin/api/modules/cms";
import { Button } from "@admin/common/ui/button";
import { cn } from "@admin/common/utils/style";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@admin/common/ui/empty";
import { TranslationControl, type TranslationControlHandle } from "@admin/features/internal/translation/public";
import { useThemeSettingLoad } from "../theme/components/theme-setting-texts";
import { siteShellIdentityQueryKey } from "../site/lib/site-shell-identity";
import { useCmsSite } from "../site/site-state";
import type { CmsValueOwner } from "../contract/field-owner.ts";
import { cmsValueTypeShape } from "../contract/value-resource.ts";
import { customPropertyOwnerLabel, localizableFieldTypes, type FieldDefinitionRow } from "../field/lib/field-definition";
import { cmsSettingTypes, type CmsSettingType } from "../theme/data/settings";
import { useCmsFormTypeRegistry } from "./use-cms-form-types";
import {
  buildFixedPropertyChanges,
  buildFixedPropertyDefaults,
  buildCustomPropertyFields,
  validateCustomPropertyValues,
  type CustomPropertyFormValues,
} from "./custom-property-values";

type Props = {
  siteId: string;
  definitionOwnerId: string;
  valueOwnerType: CmsValueOwner;
  valueOwnerId: string;
  definitions: readonly FieldDefinitionRow[];
  moduleKeysById: ReadonlyMap<string, string>;
  draftValues?: CustomPropertyFormValues;
  onDraftSaved?: () => void;
  onDraftStart?: () => boolean;
  onDraftResult?: (result: OperationResult) => void;
  agentEnabled?: boolean;
  agentDraftOnly?: boolean;
  onSaved?: () => void | Promise<void>;
  size?: AppFormControlSize;
  actionsLayout?: "row" | "stack";
};

export function hasModuleReference(
  definition: FieldDefinitionRow,
  moduleKeysById: ReadonlyMap<string, string>,
) {
  const type = definition.type;
  if (!(cmsSettingTypes as readonly string[]).includes(type) || type === "paragraph") return true;
  if (cmsValueTypeShape(type as Exclude<CmsSettingType, "paragraph">).resource !== "module") return true;
  return Boolean(definition.referenceModuleId && moduleKeysById.has(definition.referenceModuleId));
}

const baseActions: AppFormAction<CustomPropertyFormValues>[] = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  {
    key: "submit",
    label: msg("Save custom properties"),
    type: "submit",
    loadingLabel: "Saving...",
  },
];

export function CustomPropertyValueForm(props: Props) {
  const parentSources = useUiTextSources();
  const load = useThemeSettingLoad();
  if (parentSources && parentSources.size > 0) return <CustomPropertyValueFormBody {...props} />;
  if (load.status !== "ready") return null;
  return (
    <UiTextProvider texts={load.texts}>
      <CustomPropertyValueFormBody {...props} />
    </UiTextProvider>
  );
}

function CustomPropertyValueFormBody({
  siteId,
  agentEnabled,
  agentDraftOnly,
  onDraftStart,
  onDraftResult,
  definitionOwnerId,
  valueOwnerType,
  valueOwnerId,
  definitions,
  moduleKeysById,
  draftValues,
  onDraftSaved,
  onSaved,
  size,
  actionsLayout = "row",
}: Props) {
  const uiText = useUiText();
  const cmsFormTypes = useCmsFormTypeRegistry();
  const queryClient = useQueryClient();
  const { activeSite, isLoading: siteLoading } = useCmsSite();
  const translationRef = useRef<TranslationControlHandle | null>(null);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const appliedDraft = useRef<string | undefined>(undefined);
  const translationOwner = useRef(valueOwnerId);
  const [translationReady, setTranslationReady] = useState(() => draftValues === undefined);
  const activeDefinitions = useMemo(
    () =>
      definitions.filter(
        (definition) =>
          definition.ownerId === definitionOwnerId &&
          definition.targetType === valueOwnerType &&
          definition.status === "active",
      ),
    [definitionOwnerId, definitions, valueOwnerType],
  );
  const unavailableModuleFields = useMemo(
    () => activeDefinitions.filter((definition) => !hasModuleReference(definition, moduleKeysById)),
    [activeDefinitions, moduleKeysById],
  );
  const editableDefinitions = useMemo(
    () => activeDefinitions.filter((definition) => hasModuleReference(definition, moduleKeysById)),
    [activeDefinitions, moduleKeysById],
  );
  const fixedQueryKey = ["cms", "fixed-values", valueOwnerType, valueOwnerId] as const;
  const networkMode = draftValues ? "always" : undefined;
  const fixedQuery = useQuery({
    queryKey: fixedQueryKey,
    networkMode,
    queryFn: () => cmsApi.field.read({ ownerType: valueOwnerType, ownerId: valueOwnerId }),
    enabled: Boolean(valueOwnerId && valueOwnerType),
  });
  const fields = useMemo(
    () => buildCustomPropertyFields(editableDefinitions, moduleKeysById, cmsFormTypes),
    [cmsFormTypes, editableDefinitions, moduleKeysById],
  );
  const defaults = useMemo(() => {
    const loaded = buildFixedPropertyDefaults(editableDefinitions, fixedQuery.data?.fields ?? {});
    return draftValues ? { ...loaded, ...draftValues } : loaded;
  }, [draftValues, editableDefinitions, fixedQuery.data]);
  const mutation = useMutation({
    networkMode,
    mutationFn: async ({ values: formValues, report }: { values: CustomPropertyFormValues; report?: OperationControl["report"] }) => {
      if (!fixedQuery.data) throw new Error("Failed to load custom property values.");
      const changes = buildFixedPropertyChanges(editableDefinitions, formValues, fixedQuery.data.fields);
      const changed = Object.keys(changes).length > 0;
      const saved = changed ? await cmsApi.field.save({
        ownerType: valueOwnerType, ownerId: valueOwnerId, expectedRevision: fixedQuery.data.revision, values: changes,
      }) : fixedQuery.data;
      const result: OperationResult = { outcome: changed ? "saved" : "no_changes", data: { ownerId: valueOwnerId, revision: saved.revision } };
      report?.(result);
      return result;
    },
    onSuccess: async () => {
      const mounted = translationRef.current;
      setTranslationReady(true);
      await queryClient.invalidateQueries({ queryKey: fixedQueryKey });
      if (valueOwnerType === "site") await queryClient.invalidateQueries({ queryKey: siteShellIdentityQueryKey(valueOwnerId) });
      void queryClient.invalidateQueries({
        queryKey: ["cms-module-entry-options"],
      });
      mounted?.reload();
      await onSavedRef.current?.();
      toast.success(t("Custom properties updated"));
    },
    onError: async (error) => {
      toast.error(
        error instanceof Error
          ? t(error.message)
          : t("Failed to save custom properties"),
      );
      if (draftValues && error instanceof HttpError && error.kind === "conflict") {
        await queryClient.invalidateQueries({ queryKey: fixedQueryKey });
      }
    },
  });
  const { mutateAsync } = mutation;
  const saveProperties = useCallback(async (values: CustomPropertyFormValues, report?: OperationControl["report"]) => {
    let confirmed = false;
    try {
      return await mutateAsync({ values, report: (result) => {
        confirmed = true;
        report?.(result);
        if (draftValues) onDraftResult?.(result);
      } });
    } catch (error) {
      if (draftValues && !confirmed) onDraftResult?.(operationFailure(error));
      throw error;
    } finally {
      if (draftValues && confirmed) onDraftSaved?.();
    }
  }, [draftValues, mutateAsync, onDraftResult, onDraftSaved]);
  useEffect(() => {
    if (translationOwner.current === valueOwnerId) return;
    translationOwner.current = valueOwnerId;
    appliedDraft.current = undefined;
    setTranslationReady(draftValues === undefined);
  }, [draftValues, valueOwnerId]);
  useEffect(() => {
    if (draftValues && fixedQuery.isError && fixedQuery.data === undefined) {
      onDraftResult?.(operationFailure(fixedQuery.error, false));
    }
  }, [draftValues, fixedQuery.data, fixedQuery.error, fixedQuery.isError, onDraftResult]);

  useEffect(() => {
    if (!draftValues) return;
    if (appliedDraft.current === valueOwnerId) return;
    if (siteLoading || !activeSite) return;
    if (fixedQuery.isLoading || fixedQuery.isFetching || fixedQuery.data === undefined) return;
    appliedDraft.current = valueOwnerId;
    if (onDraftStart?.() === false) return;
    void saveProperties(draftValues).catch(() => undefined);
  }, [
    activeSite,
    draftValues,
    onDraftStart,
    saveProperties,
    siteLoading,
    valueOwnerId,
    fixedQuery.data,
    fixedQuery.isFetching,
    fixedQuery.isLoading,
  ]);

  const showTranslations = hasLocalizedDefinitions(editableDefinitions) && translationReady;
  const actions = propertyActions(showTranslations ? [{
    id: valueOwnerId,
    content: (
      <TranslationControl
        ref={translationRef}
        className={cn(actionsLayout === "stack" && "w-full", size === "sm" && "h-9!")}
        translationKey={`cms.field.owner.${valueOwnerType}.${valueOwnerId}`}
      />
    ),
  }] : [], actionsLayout);

  if (fixedQuery.isLoading)
    return (
      <div className="py-8 text-center text-sm text-muted-foreground">
        {t("Loading custom properties...")}</div>
    );
  if (fixedQuery.isError && fixedQuery.data === undefined)
    return (
      <div className="flex flex-col items-center gap-3 py-8">
        <p className="text-center text-sm text-destructive">{t("Failed to load custom property values.")}</p>
        <Button
          type="button"
          variant="outline"
          disabled={fixedQuery.isFetching}
          onClick={() => void fixedQuery.refetch()}
        >
          {fixedQuery.isFetching ? t("Retrying...") : t("Retry")}
        </Button>
      </div>
    );
  if (editableDefinitions.length === 0 && unavailableModuleFields.length === 0) {
    const ownerLabel = customPropertyOwnerLabel(valueOwnerType);
    return (
      <Empty className="mx-auto w-full max-w-md border-none py-8 md:py-12">
        <EmptyHeader>
          <EmptyMedia variant="icon"><Hexagon /></EmptyMedia>
          <EmptyTitle>{t("No fields")}</EmptyTitle>
          <EmptyDescription>
            {t("No {owner} fields are configured.", { owner: t(ownerLabel) })}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <>
    {unavailableModuleFields.length > 0 ? (
      <p className="px-4 pb-2 text-sm text-muted-foreground">
        {unavailableModuleFields.map((definition) => uiText(definition.label)).join(", ")} {t("cannot be edited until the referenced module is available. Existing values stay unchanged.")}</p>
    ) : null}
    {editableDefinitions.length > 0 ? (
    <AppForm<CustomPropertyFormValues>
      key={draftValues ? valueOwnerId : `${valueOwnerId}-${fixedQuery.data?.revision ?? ""}`}
      size={size}
      defaultValues={defaults}
      fields={fields}
      actions={actions}
      actionsClassName="bg-background py-4"
      actionsLayout={actionsLayout}
      disabled={mutation.isPending}
      layout={{ columns: 1, maxWidth: "md", align: "center" }}
      onValidate={({ values: next }) =>
        validateCustomPropertyValues(editableDefinitions, next)
      }
      onSubmit={(next) => saveProperties(next)}
      agent={agentEnabled === undefined ? undefined : {
        label: "Entry properties", tab: "properties", enabled: agentEnabled, validate: true,
        operation: agentDraftOnly ? undefined : {
          name: "saveProperties", description: "Save the current custom property draft.",
          affects: "The editable custom properties of this entry.",
          target: { siteId, moduleId: definitionOwnerId, entryId: valueOwnerId },
          async run(values, control) {
            if (!control.isCurrent()) return { outcome: "cancelled" };
            return saveProperties(values, control.report);
          },
        },
      }}
    />
    ) : null}
    </>
  );

}

function propertyActions(
  translations: readonly { id: string; content: ReactNode }[],
  layout: "row" | "stack",
): AppFormAction<CustomPropertyFormValues>[] {
  const translationActions = translations.map((item) => ({
    key: `translation-${item.id}`,
    label: "Translations",
    type: "button" as const,
    content: item.content,
  }));
  if (layout !== "stack") return [...translationActions, ...baseActions];
  return [...baseActions, ...translationActions];
}

function hasLocalizedDefinitions(definitions: readonly FieldDefinitionRow[]) {
  const localizable = new Set<string>(localizableFieldTypes);
  return definitions.some((definition) => definition.localized && localizable.has(definition.type));
}

export { validateCustomPropertyValues };
