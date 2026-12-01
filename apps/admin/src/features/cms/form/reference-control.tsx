import { usePickerTarget } from "@admin/common/form/form-draft-source";
import { useFormControlPicker, type PickerGuard } from "@admin/common/agent/picker";
import { FieldPickerAgent, usePickerDraftReadBack, type PickerMode } from "@admin/common/form/picker-agent";
import { activeSiteModulesQueryOptions } from "@admin/features/cms/modules/lib/site-modules";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { FieldValues } from "react-hook-form";
import { useFormContext, useWatch } from "react-hook-form";
import { Boxes } from "lucide-react";

import { t, useUiText, msg } from "@admin/common/i18n";
import { cmsModuleKindHasPages, isCmsModuleKind } from "../contract/module-kind.ts";
import type {
  FormControlComponentProps,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import { FormField, FormItem } from "@admin/common/ui/form";
import { cmsAssetBrowserUrl } from "../assets/lib/browser-url";
import {
  CmsReferenceValueField,
  type CmsReferenceAddMenuItem,
} from "./reference-value-field";
import { CmsSelectTrigger } from "./select-trigger";
import {
  ModuleEntrySelectorSheet,
  type ModuleEntryOption,
} from "./module-entry-selector";
import {
  useCmsFormSiteId,
  useResolvedCmsLinks,
  useResolvedCmsModuleEntries,
} from "./resource-context";
import {
  cmsEntryLinkParts,
  joinCmsAddress,
  formatModuleReference,
  isCmsLinkStored,
  isCmsModuleRef,
  cmsStoredLinkRole,
  moduleKeyFromReference,
} from "./editor-document";

const cmsEntryId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function moduleEntryTitle(moduleKey: string | undefined, id: string, label?: string) {
  return label?.trim() || (moduleKey ? `${moduleKey} · ${id}` : id);
}
type Reference = { id: string; reference: `module.${string}`; label?: string };
const references = (value: unknown): Reference[] =>
  (Array.isArray(value) ? value : value ? [value] : []).filter(
    (item): item is Reference => isCmsModuleRef(item),
  );

/**
 * Theme Setting / Datas / CMS model `module`/`modules` type control.
 * Values always persist as `{ id, reference }` (moduleKey). Field `props.reference`
 * only locks the selector to one Module; it is not a substitute for the value.
 *
 * `props.display === "select"`: select/tags outer chrome (title only); picking still
 * uses ModuleEntrySelectorSheet. Used by query filter forms.
 */
export function CmsModuleControl<TValues extends FieldValues>({
  fieldSchema,
  disabled,
}: FormControlComponentProps<TValues>) {
  const agentEnabled = useFormControlPicker("moduleEntry");
  const uiText = useUiText();
  const { control, getValues } = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const { record, readBackControl } = usePickerDraftReadBack(agentEnabled, schema.name);
  const props = fieldSchema.props ?? {};
  const siteId = useCmsFormSiteId();
  const multiple = props.multiple === true;
  const moduleKind =
    typeof props.kind === "string" && isCmsModuleKind(props.kind) ? props.kind : undefined;
  const requirePage = (moduleKind !== undefined && cmsModuleKindHasPages(moduleKind)) || props.requirePage === true;
  const crossModule = props.crossModule === true;
  const selectDisplay = props.display === "select";
  const reference =
    typeof props.reference === "string" ? props.reference.trim() : "";
  const hasReference = Boolean(reference);
  const maximum = Number(props.maxItems ?? Infinity);
  const pickerIdentity = JSON.stringify([siteId, schema.name, reference, moduleKind, requirePage, crossModule, multiple, maximum]);
  const captureTarget = usePickerTarget(getValues, pickerIdentity,
    Boolean(siteId) && !disabled && (hasReference || crossModule));
  const [selectorTarget, setSelectorTarget] = useState<{
    target: "add" | number;
    moduleKey: string;
    current?: PickerGuard;
    mode?: PickerMode;
  }>();
  const modulesQuery = useQuery({
    ...activeSiteModulesQueryOptions(siteId),
    enabled: Boolean(siteId) && (hasReference || crossModule),
  });
  const moduleByKey = useMemo(
    () => new Map((modulesQuery.data ?? []).map((item) => [item.key, item])),
    [modulesQuery.data],
  );
  const selectedForResolution = references(
    useWatch({ control, name: schema.name }),
  );
  const resolvedModule = hasReference ? moduleByKey.get(reference) : undefined;
  const entryRefs = useMemo(
    () => selectedForResolution.flatMap((item) => {
      const key = crossModule ? moduleKeyFromReference(item.reference) ?? "" : reference;
      if (!key || !cmsEntryId.test(item.id) || !moduleByKey.has(key)) return [];
      return [{ reference: key, id: item.id }];
    }),
    [crossModule, moduleByKey, reference, selectedForResolution],
  );
  const resolvedEntries = useResolvedCmsModuleEntries(entryRefs);
  const resolutionComplete = !modulesQuery.isLoading && !resolvedEntries.isLoading;
  const presentationLinks = [...resolvedEntries.data.values()].flatMap((item) => item.entryLink && isCmsLinkStored(item.entryLink) ? [item.entryLink] : []);
  const presentationSiteLinkIds = presentationLinks.flatMap((link) => cmsStoredLinkRole(link.reference) === "asset" ? [link.id] : []);
  const presentationModuleLinks = presentationLinks.flatMap((link) => {
    const key = moduleKeyFromReference(link.reference);
    return key ? [{ reference: key, id: link.id }] : [];
  });
  const resolvedPresentationLinks = useResolvedCmsLinks(presentationSiteLinkIds);
  const resolvedPresentationEntries = useResolvedCmsModuleEntries(presentationModuleLinks);
  const canOpenSelector =
    Boolean(siteId) && (crossModule || (hasReference && Boolean(resolvedModule)));

  return (
    <FormField
      control={control}
      name={schema.name}
      render={({ field }) => {
        const selected = references(field.value);
        const fieldDisabled =
          Boolean(disabled) || (!hasReference && !crossModule);
        // Title button matches asset: it stays available for another item.
        // A single module keeps the button so the current entry can be replaced.
        // A missing module record still opens the selector, which reports that state.
        const canAdd =
          Boolean(siteId) &&
          !fieldDisabled &&
          (multiple ? selected.length < maximum : true);
        const canCopyItem =
          Boolean(siteId) && !fieldDisabled && multiple && selected.length < maximum;
        const reorder = (from: number, to: number) => {
          const next = [...selected];
          const [item] = next.splice(from, 1);
          if (item) next.splice(to, 0, item);
          field.onChange(multiple ? next : (next[0] ?? null));
        };
        const titleFor = (item: Reference) => {
          const moduleKey =
            moduleKeyFromReference(item.reference) ?? reference;
          return moduleEntryTitle(
            moduleKey,
            item.id,
            resolvedEntries.data.get(`${moduleKey}:${item.id}`)?.label,
          );
        };
        const openSelector = (
          target: "add" | number = "add",
          moduleKey = reference,
        ) => {
          if (!siteId || fieldDisabled || !moduleKey) return;
          const current = captureTarget();
          if (current()) setSelectorTarget({ target, moduleKey, current });
        };
        const selectableModules = (modulesQuery.data ?? []).filter(
          (module) => !moduleKind || module.type === moduleKind,
        );
        const moduleMenu: CmsReferenceAddMenuItem[] = !hasReference
          ? selectableModules.length > 0
            ? selectableModules.map((module) => ({
                label: module.name,
                description: module.key,
                onSelect: () => openSelector("add", module.key),
              }))
            : [
                {
                  label: modulesQuery.isLoading
                    ? msg("Modules (loading…)")
                    : modulesQuery.isError
                      ? "Modules unavailable"
                      : msg("No modules"),
                  disabled: true,
                },
              ]
          : [];
        const removeAt = (index: number) => {
          field.onChange(
            multiple
              ? selected.filter((_, candidate) => candidate !== index)
              : null,
          );
        };
        const sheet =
          selectorTarget !== undefined && siteId ? (
            <ModuleEntrySelectorSheet
              open
              siteId={siteId}
              moduleReference={selectorTarget.moduleKey}
              requirePage={requirePage}
              multiple={multiple && selectorTarget.mode !== "replaceItem"}
              maximum={selectorTarget.mode === "append" ? maximum - selected.length : maximum}
              allowEmpty={multiple && selectorTarget.mode === "editSelection"}
              pickerCurrent={selectorTarget.current}
              initial={(selectorTarget.mode && selectorTarget.mode !== "editSelection" ? [] : selected).map((item) => {
                const moduleKey =
                  moduleKeyFromReference(item.reference) ?? reference;
                const resolved = resolvedEntries.data.get(`${moduleKey}:${item.id}`);
                return {
                  id: item.id,
                  moduleKey: moduleKey || "unknown",
                  status: "inactive" as const,
                  parentEntryId: null,
                  sortOrder: 0,
                  createdAt: "",
                  stale: false,
                  presentation: {
                    title: moduleEntryTitle(moduleKey, item.id, resolved?.label),
                    ...(resolved?.entryLink ? { link: resolved.entryLink } : {}),
                  },
                  fields: {},
                };
              })}
              onOpenChange={(open) => {
                if (!open) setSelectorTarget(undefined);
              }}
              onSelect={(items: ModuleEntryOption[]) => {
                const writeSelection = (value: Reference | Reference[] | null) => {
                  record(value);
                  field.onChange(value);
                };
                const next = items.map((item) => ({
                  id: item.id,
                  reference: formatModuleReference(item.moduleKey),
                }));
                if (selectorTarget.current?.() === false) return false;
                if (selectorTarget.mode === "append") {
                  const keys = new Set(selected.map((item) => `${item.reference}:${item.id}`));
                  writeSelection([...selected, ...next.filter((item) => !keys.has(`${item.reference}:${item.id}`))].slice(0, maximum));
                } else if (selectorTarget.mode === "replaceItem" && typeof selectorTarget.target === "number") {
                  const index = selectorTarget.target;
                  const replacement = next[0];
                  if (!replacement || !selected[index] || selected.some((item, at) =>
                    at !== index && item.id === replacement.id && item.reference === replacement.reference)) return false;
                  writeSelection(selected.map((item, at) => at === index ? replacement : item));
                } else writeSelection(multiple ? next : (next[0] ?? null));
                const commit = fieldSchema.props?.onCommit;
                if (typeof commit === "function") (commit as (items: ModuleEntryOption[]) => void)(items);
                setSelectorTarget(undefined);
              }}
              readBackControl={readBackControl}
            />
          ) : null;

        const pickerItems = selected.map((item, index) => ({ id: `entry-${index}`, label: titleFor(item) }));
        const pickerAgent = <FieldPickerAgent
          enabled={agentEnabled && canOpenSelector && !fieldDisabled && !selectorTarget}
          field={schema.name} label={schema.label} identity={pickerIdentity} kind="moduleEntry"
          modes={multiple ? [...(canAdd ? ["append" as const] : []), "editSelection", ...(selected.length ? ["replaceItem" as const] : [])] : ["set"]}
          items={pickerItems}
          sources={hasReference ? undefined : selectableModules.map((module) => ({ id: module.key, label: module.name }))}
          open={({ mode, itemId, sourceId }, current) => {
            const index = pickerItems.findIndex((item) => item.id === itemId);
            const moduleKey = hasReference ? reference : sourceId ?? (index >= 0 ? moduleKeyFromReference(selected[index]!.reference) : undefined);
            if (!moduleKey || !selectableModules.some((module) => module.key === moduleKey) || (mode === "replaceItem" && index < 0)) return false;
            const issued = captureTarget(current);
            if (!issued()) return false;
            setSelectorTarget({ target: mode === "replaceItem" ? index : "add", moduleKey, current: issued, mode });
            return true;
          }}
        />;

        if (selectDisplay) {
          const placeholder = !hasReference && !crossModule
            ? t("Configure props.reference (module key) before selecting entries.")
            : modulesQuery.isError
              ? t("Modules unavailable")
              : !crossModule && !resolvedModule && modulesQuery.isSuccess
                ? t("Module unavailable: {reference}", { reference })
                : schema.placeholder
                  ? t(schema.placeholder)
                  : t("Select {label}", { label: uiText(schema.label) });
          return (
            <FormItem>
              {pickerAgent}
              <CmsSelectTrigger
                items={selected.map((item) => {
                  const moduleKey =
                    moduleKeyFromReference(item.reference) ?? reference;
                  return {
                    key: `${moduleKey}:${item.id}`,
                    title: titleFor(item),
                  };
                })}
                fieldLabel={schema.label}
                fieldDescription={
                  hasReference || crossModule
                    ? schema.description
                    : [
                        schema.description ? t(schema.description) : "",
                        t("module/modules fields require props.reference (module key)."),
                      ]
                        .filter(Boolean)
                        .join(" ")
                }
                required={fieldSchema.required}
                multiple={multiple}
                disabled={fieldDisabled || !canOpenSelector}
                placeholder={placeholder}
                onOpen={() => openSelector("add")}
                {...(!hasReference ? { menu: moduleMenu } : {})}
                onRemove={removeAt}
                onClear={() => field.onChange(multiple ? [] : null)}
              />
              {sheet}
            </FormItem>
          );
        }

        return (
          <FormItem>
            {pickerAgent}
            <CmsReferenceValueField
              items={selected.map((item) => {
                const moduleKey =
                  moduleKeyFromReference(item.reference) ?? reference;
                const key = `${moduleKey}:${item.id}`;
                const resolved = resolvedEntries.data.get(key);
                const imageUrl = resolved?.image?.url;
                const title = moduleEntryTitle(moduleKey, item.id, resolved?.label);
                const description = !resolved
                  ? !hasReference && !crossModule
                    ? t("Module field requires props.reference (module key).")
                    : crossModule && !moduleKey
                      ? t("Unavailable Module entry")
                      : modulesQuery.isError
                        ? t("Modules unavailable")
                        : !crossModule &&
                            !resolvedModule &&
                            modulesQuery.isSuccess
                          ? t("Unavailable Module · {reference}", { reference })
                          : modulesQuery.isLoading || resolvedEntries.isLoading
                            ? t("{module} · Loading entry…", { module: moduleKey || t("Module") })
                            : resolvedEntries.isError
                              ? undefined
                              : resolutionComplete && (crossModule || resolvedModule)
                                ? t("Unavailable Module entry · {module}", { module: moduleKey || t("unknown Module") })
                                : undefined
                  : joinCmsAddress([
                      resolved.href ?? moduleKey,
                      resolved.remark,
                      ...cmsEntryLinkParts(
                        resolved.entryLink,
                        resolvedPresentationLinks.data,
                        resolvedPresentationEntries.data,
                      ),
                    ], title) || undefined;
                return {
                  key,
                  title,
                  ...(description ? { description } : {}),
                  ...(imageUrl
                    ? {
                        image: {
                          src: cmsAssetBrowserUrl(imageUrl),
                          alt: title,
                        },
                      }
                    : {}),
                  icon: <Boxes className="size-4" />,
                };
              })}
              fieldLabel={schema.label}
              fieldDescription={
                hasReference || crossModule
                  ? schema.description
                  : [
                      schema.description,
                      "module/modules fields require props.reference (module key).",
                    ]
                      .filter(Boolean)
                      .join(" ")
              }
              required={fieldSchema.required}
              itemLabel="Module"
              multiple={multiple}
              disabled={fieldDisabled}
              canAdd={canAdd}
              canCopy={() => canCopyItem}
              addLabel={hasReference && resolvedModule ? "Select entry" : msg("Select module")}
              {...(!hasReference ? { addMenu: moduleMenu } : {})}
              emptyText={
                !hasReference && !crossModule
                  ? t("Configure props.reference (module key) before selecting entries.")
                  : modulesQuery.isError
                    ? t("Modules unavailable")
                    : !crossModule &&
                        !resolvedModule &&
                        modulesQuery.isSuccess
                      ? t("Module unavailable: {reference}", { reference })
                      : hasReference && resolvedModule
                        ? t("No entry selected.")
                        : t("No module selected.")
              }
              onAdd={() => openSelector("add")}
              onEdit={(index) => {
                const moduleKey =
                  moduleKeyFromReference(selected[index]?.reference) ??
                  reference;
                openSelector(index, moduleKey);
              }}
              onCopy={(index) => {
                const source = selected[index];
                if (!source || !canCopyItem) return;
                const next = [...selected];
                next.splice(index + 1, 0, { ...source });
                field.onChange(multiple ? next : (next[0] ?? null));
              }}
              onRemove={removeAt}
              onReorder={reorder}
            />
            {sheet}
          </FormItem>
        );
      }}
    />
  );
}
