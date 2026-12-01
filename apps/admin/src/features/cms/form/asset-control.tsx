import type { AssistantJson } from "@admin/api/modules/ai";
import { usePickerTarget } from "@admin/common/form/form-draft-source";
import { useFormControlPicker, type PickerGuard } from "@admin/common/agent/picker";
import { FieldPickerAgent, usePickerDraftReadBack } from "@admin/common/form/picker-agent";
import { useRef, useState, type ReactNode } from "react";
import type { FieldValues } from "react-hook-form";
import { useFormContext } from "react-hook-form";
import { AudioLines, File, Image, Video } from "lucide-react";
import type {
  FormControlComponentProps,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import { FormField, FormItem } from "@admin/common/ui/form";
import { CmsAssetSelectorSheet } from "../assets";
import { isCmsAssetType } from "../contract/resource-ref";
import {
  CmsAssetCardVisual,
  resolvedCmsAssetCardFields,
} from "../assets/components/asset-card-visual";
import {
  formatAssetReference,
  isCmsAssetRef,
  type CmsAssetType,
  type CmsResourceRef,
} from "./editor-document";
import { useCmsFormSiteId, useResolvedCmsAssets } from "./resource-context";
import { CmsReferenceValueField } from "./reference-value-field";
import { CmsSelectTrigger } from "./select-trigger";
import {
  editorAssetPreviewMimeType,
  useCmsEditorAssetPreview,
} from "./editor-asset-preview";
import { t, useUiText, msg } from "@admin/common/i18n";


type Reference = Extract<CmsResourceRef, { reference: `asset.${string}` }>;

const assetTypeLabels = {
  file: msg("File"),
  image: msg("Image"),
  audio: msg("Audio"),
  video: msg("Video"),
} satisfies Record<CmsAssetType, string>;

/**
 * Theme Setting / Datas / CMS model asset types.
 * `props.display === "select"`: select/tags outer chrome (name only); picking still
 * uses CmsAssetSelectorSheet. Used by query filter forms.
 */
export function CmsAssetControl<TValues extends FieldValues>({
  fieldSchema,
  disabled,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const [selectorTarget, setSelectorTarget] = useState<"add" | number>();
  const props = fieldSchema.props ?? {};
  const multiple = props.multiple === true;
  const siteId = useCmsFormSiteId();
  const resourceType =
    typeof props.resourceType === "string"
      ? (props.resourceType as CmsAssetType)
      : undefined;
  const assetTypes = Array.isArray(props.assetTypes) ? props.assetTypes.filter(isCmsAssetType) : undefined;
  const expectedReference = resourceType
    ? formatAssetReference(resourceType)
    : undefined;
  return (
    <FormField
      control={control}
      name={schema.name}
      render={({ field }) => {
        const candidates: unknown[] = Array.isArray(field.value)
          ? (field.value as unknown[])
          : field.value
            ? [field.value]
            : [];
        const references = candidates.filter((item): item is Reference => {
          if (!isCmsAssetRef(item)) return false;
          return assetTypes
            ? assetTypes.some((kind) => item.reference === formatAssetReference(kind))
            : !expectedReference || item.reference === expectedReference;
        });
        return (
          <CmsAssetFieldContent
            field={field}
            references={references}
            multiple={multiple}
            disabled={Boolean(disabled) || Boolean(assetTypes && field.value && !Array.isArray(field.value))}
            assetTypes={assetTypes}
            candidates={candidates}
            selectorTarget={selectorTarget}
            setSelectorTarget={setSelectorTarget}
            props={props}
            siteId={siteId}
            resourceType={resourceType}
            schema={schema}
            description={fieldSchema.description}
          />
        );
      }}
    />
  );
}

function CmsAssetFieldContent({
  field,
  references,
  candidates,
  assetTypes,
  multiple,
  disabled,
  selectorTarget,
  setSelectorTarget,
  props,
  siteId,
  resourceType,
  schema,
  description,
}: {
  field: { onChange: (value: unknown) => void };
  references: Reference[];
  candidates: unknown[];
  assetTypes?: readonly CmsAssetType[];
  multiple: boolean;
  disabled: boolean;
  selectorTarget?: "add" | number;
  setSelectorTarget: (value: "add" | number | undefined) => void;
  props: Record<string, unknown>;
  siteId: string;
  resourceType?: CmsAssetType;
  schema: { name: string; label: string; required?: boolean; placeholder?: string };
  description?: string;
}) {
  const uiText = useUiText();
  const agentEnabled = useFormControlPicker("asset");
  const { record, readBackControl } = usePickerDraftReadBack(agentEnabled, schema.name);
  const referenceSet = new Set<unknown>(references);
  const legacyCount = assetTypes ? candidates.length - references.length : 0;
  const restoreLegacyItems = (next: Reference[]) => {
    if (!legacyCount) return next;
    const merged: unknown[] = [];
    let index = 0;
    for (const item of candidates) {
      if (!referenceSet.has(item)) merged.push(item);
      else if (index < next.length) merged.push(next[index++]);
    }
    return merged.concat(next.slice(index));
  };
  const writeSelection = (value: Reference | Reference[]) => {
    const stored = Array.isArray(value) ? restoreLegacyItems(value) : value;
    record(stored as AssistantJson);
    field.onChange(stored);
  };
  const { getValues } = useFormContext();
  const liveGuard = useRef<PickerGuard | undefined>(undefined);
  const pickerIdentity = JSON.stringify([siteId, schema.name, resourceType, assetTypes, multiple, props.maxItems, props.excludeExtensionId]);
  const captureTarget = usePickerTarget(getValues, pickerIdentity, Boolean(siteId) && !disabled);
  function openPicker(target: "add" | number, guard?: PickerGuard) {
    const issued = captureTarget(guard);
    if (!issued()) return false;
    liveGuard.current = issued;
    setSelectorTarget(target);
    return true;
  }
  const assetType = resourceType ?? "file";
  const selectDisplay = props.display === "select";
  const toReference = (id: string, kind: string): Reference => ({
    reference: formatAssetReference(assetTypes && isCmsAssetType(kind) ? kind : assetType),
    id,
  });
  const resolvedQuery = useResolvedCmsAssets(references.map((item) => item.id));
  const resolved = new Map(
    (resolvedQuery.data ?? []).map((item) => [item.id, item]),
  );
  const itemKeys = useRef<string[]>([]);
  const keySequence = useRef(0);
  const allocKey = () => {
    const key = `${assetType}-${keySequence.current}`;
    keySequence.current += 1;
    return key;
  };
  while (itemKeys.current.length < references.length) {
    itemKeys.current.push(allocKey());
  }
  if (itemKeys.current.length > references.length) {
    itemKeys.current.length = references.length;
  }
  const resolvedInOrder = references.map((item) => resolved.get(item.id));
  const { openPreview, previewUi, isPreviewable } =
    useCmsEditorAssetPreview(resolvedInOrder);
  const icon = ({
    file: <File className="size-4" />,
    image: <Image className="size-4" />,
    audio: <AudioLines className="size-4" />,
    video: <Video className="size-4" />,
  } satisfies Record<CmsAssetType, ReactNode>)[assetType];
  const typeLabel = assetTypeLabels[assetType];
  const maximum = Number(props.maxItems ?? Infinity) - legacyCount;
  const commit = (next: Reference[]) =>
    field.onChange(multiple ? restoreLegacyItems(next) : (next[0] ?? null));
  const remove = (index: number) => {
    itemKeys.current.splice(index, 1);
    if (legacyCount) {
      let current = 0;
      field.onChange(candidates.filter((item) => !referenceSet.has(item) || current++ !== index));
    } else commit(references.filter((_, candidate) => candidate !== index));
  };
  const reorder = (from: number, to: number) => {
    const next = [...references];
    const [item] = next.splice(from, 1);
    if (item) next.splice(to, 0, item);
    const [itemKey] = itemKeys.current.splice(from, 1);
    if (itemKey) itemKeys.current.splice(to, 0, itemKey);
    commit(next);
  };
  const canOpenSelector = Boolean(siteId) && !disabled;
  const sheet =
    selectorTarget !== undefined && siteId ? (
      <CmsAssetSelectorSheet
        open
        multiple={multiple && selectorTarget === "add"}
        maximum={multiple && selectorTarget === "add" ? maximum - references.length : 1}
        pickerCurrent={() => liveGuard.current?.() !== false}
        readBackControl={readBackControl}
        onOpenChange={(open) => {
          if (!open) {
            liveGuard.current = undefined;
            setSelectorTarget(undefined);
          }
        }}
        siteId={siteId}
        assetType={assetTypes ? undefined : resourceType}
        assetTypes={assetTypes}
        {...(typeof props.excludeExtensionId === "string"
          ? { excludeExtensionId: props.excludeExtensionId }
          : {})}
        onSelect={(asset) => {
          const selected = toReference(asset.extensionId!, asset.assetType);
          if (!multiple) writeSelection(selected);
          else if (typeof selectorTarget === "number") {
            if (!references[selectorTarget] || references.some((item, index) =>
              index !== selectorTarget && item.id === selected.id)) return false;
            const next = [...references];
            next[selectorTarget] = selected;
            writeSelection(next);
          } else
            writeSelection([
              ...references.filter((item) => item.id !== selected.id),
              selected,
            ]);
          setSelectorTarget(undefined);
        }}
        onSelectMany={(assets) => {
          const selected = assets.map((asset) =>
            toReference(asset.extensionId!, asset.assetType),
          );
          const selectedIds = new Set(selected.map((item) => item.id));
          writeSelection(
            [
              ...references.filter((item) => !selectedIds.has(item.id)),
              ...selected,
            ].slice(0, maximum),
          );
          setSelectorTarget(undefined);
        }}
      />
    ) : null;

  const pickerAgent = <FieldPickerAgent
    enabled={agentEnabled && canOpenSelector && selectorTarget === undefined}
    field={schema.name} label={schema.label} identity={pickerIdentity} kind="asset"
    modes={multiple ? [...(references.length < maximum ? ["append" as const] : []), ...(references.length ? ["replaceItem" as const] : [])] : ["set"]}
    items={references.map((item, index) => ({ id: itemKeys.current[index] ?? item.id, label: resolved.get(item.id)?.name ?? item.id }))}
    open={({ mode, itemId }, current) => {
      const index = itemKeys.current.indexOf(itemId ?? "");
      if (mode === "replaceItem" && index < 0) return false;
      return openPicker(mode === "replaceItem" ? index : "add", current);
    }}
  />;

  if (selectDisplay) {
    return (
      <FormItem>
          {pickerAgent}
        <CmsSelectTrigger
          items={references.map((item, index) => ({
            key: itemKeys.current[index] ?? item.id,
            title: resolved.get(item.id)?.name ?? item.id,
          }))}
          fieldLabel={schema.label}
          fieldDescription={description}
          required={schema.required}
          multiple={multiple}
          disabled={!canOpenSelector}
          placeholder={schema.placeholder ? uiText(schema.placeholder) : t("Select {label}", { label: uiText(schema.label) })}
          onOpen={() => {
            if (canOpenSelector) openPicker("add");
          }}
          onRemove={remove}
          onClear={() => {
            itemKeys.current = [];
            commit([]);
          }}
        />
        {sheet}
      </FormItem>
    );
  }

  return (
    <FormItem>
          {pickerAgent}
      {legacyCount > 0 && <p className="text-sm text-muted-foreground">{t("Existing media with custom settings is kept in the gallery.")}</p>}
      <CmsReferenceValueField
        items={references.map((item, index) => {
          const resource = resolved.get(item.id);
          const mime = resource
            ? editorAssetPreviewMimeType(resource)
            : undefined;
          return {
            key: itemKeys.current[index] ?? `${item.id}:${index}`,
            title: resource?.name ?? item.id,
            description: resource
              ? `${resource.type}${resource.provider ? ` · ${resource.provider}` : ""}`
              : resolvedQuery.isLoading
                ? "Resolving…"
                : "Unavailable",
            ...(resource
              ? {
                  media: (
                    <CmsAssetCardVisual
                      {...resolvedCmsAssetCardFields(resource)}
                      mimeType={mime ?? `${resource.type}/`}
                      sizes="32px"
                      iconClassName="size-4 text-muted-foreground"
                      className="size-full"
                    />
                  ),
                }
              : { icon }),
          };
        })}
        fieldLabel={schema.label}
        fieldDescription={description}
        required={schema.required}
        itemLabel={t(typeLabel)}
        multiple={multiple}
        disabled={disabled}
        canAdd={
          Boolean(siteId) &&
          (multiple ? references.length < maximum : references.length === 0)
        }
        addLabel={t("Select {label}", { label: t(typeLabel) })}
        emptyText={t("No {type} selected.", { type: t(typeLabel) })}
        onAdd={() => openPicker("add")}
        onCopy={(index) => {
          if (!multiple || references.length >= maximum) return;
          const source = references[index];
          if (!source) return;
          const next = [...references];
          next.splice(index + 1, 0, { ...source });
          itemKeys.current.splice(index + 1, 0, allocKey());
          commit(next);
        }}
        onEdit={(index) => openPicker(index)}
        canCopy={() => multiple && references.length < maximum}
        canPreview={(index) => isPreviewable(resolvedInOrder[index])}
        onPreview={(index) => openPreview(index)}
        onRemove={remove}
        onReorder={reorder}
      />
      {sheet}
      {previewUi}
    </FormItem>
  );
}
