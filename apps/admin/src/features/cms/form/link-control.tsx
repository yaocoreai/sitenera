import { usePickerTarget } from "@admin/common/form/form-draft-source";
import { useFormControlPicker, type PickerGuard } from "@admin/common/agent/picker";
import { FieldPickerAgent, usePickerDraftReadBack } from "@admin/common/form/picker-agent";
import { activeSiteModulesQueryOptions } from "@admin/features/cms/modules/lib/site-modules";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FieldValues, Path, PathValue } from "react-hook-form";
import { useFormContext, useWatch } from "react-hook-form";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Link } from "lucide-react";
import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import type {
  FormControlComponentProps,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import { FormField, FormItem } from "@admin/common/ui/form";
import { Input } from "@admin/common/ui/input";
import { Label } from "@admin/common/ui/label";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { Button } from "@admin/common/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@admin/common/ui/select";
import { CmsAssetSelectorSheet } from "../assets/components/cms-asset-selector-sheet";
import { isCmsLinkHrefStored } from "../contract/link.ts";
import { cmsAssetBrowserUrl } from "../assets/lib/browser-url";
import {
  cmsEntryLinkParts,
  joinCmsAddress,
  cmsStoredLinkRole,
  formatAssetReference,
  formatModuleReference,
  isCmsStoredAssetType,
  isCmsLinkStored,
  moduleKeyFromReference,
  readCmsLinkSettingValues,
  type CmsEditorLink,
  type CmsEditorLinkValue,
  type CmsLinkHrefStored,
  type CmsLinkSettingValue,
} from "./editor-document";
import { CmsLinkDialog } from "./link-dialog";
import { cmsPageModules, linkToDraft, type CmsLinkDraft } from "./link-editor-fields";
import { ModuleEntrySelectorSheet } from "./module-entry-selector";
import type { ModuleEntryOption } from "./module-entry-selector/types";
import {
  useCmsFormSiteId,
  useResolvedCmsLinks,
  useResolvedCmsModuleEntries,
} from "./resource-context";
import { CmsReferenceValueField } from "./reference-value-field";
import { t, msg } from "@admin/common/i18n";


type LinkEditorState = {
  draft: CmsLinkDraft;
  index?: number;
  title: string;
  description: string;
};

type ModulePickerState = {
  moduleReference: string;
  index?: number;
};

const normalize = (value: unknown) => readCmsLinkSettingValues(Array.isArray(value) ? value : [value]);

export function CmsLinkControl<TValues extends FieldValues>({
  fieldSchema,
  disabled,
}: FormControlComponentProps<TValues>) {
  const agentEnabled = useFormControlPicker("link");
  const pickerGuard = useRef<PickerGuard | undefined>(undefined);
  const directHrefGuard = useRef<PickerGuard | undefined>(undefined);
  const { control, getValues, setValue } = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const props = fieldSchema.props ?? {};
  const multiple = props.multiple === true;
  const siteId = useCmsFormSiteId();
  const itemKeys = useRef<string[]>([]);
  const keySequence = useRef(0);
  const maximum = Number(props.maxItems ?? Infinity);
  const pickerIdentity = JSON.stringify([siteId, schema.name, multiple, maximum]);
  const captureTarget = usePickerTarget(getValues, pickerIdentity, Boolean(siteId) && !disabled);
  const captureDirectTarget = usePickerTarget(getValues, pickerIdentity, !disabled);
  const [modulePicker, setModulePicker] = useState<ModulePickerState | null>(
    null,
  );
  const [linkPicker, setLinkPicker] = useState<{ index?: number } | null>(null);
  const [editor, setEditor] = useState<LinkEditorState | null>(null);
  const [anchorEditor, setAnchorEditor] = useState<{ index?: number; value: CmsLinkHrefStored } | null>(null);
  const modulesQuery = useQuery({
    ...activeSiteModulesQueryOptions(siteId),
    enabled: Boolean(siteId),
  });
  const modules = cmsPageModules(modulesQuery.data ?? []);
  const pickedPageModule = modulePicker
    ? modules.find((module) => module.key === modulePicker.moduleReference)
    : undefined;
  useEffect(() => {
    if (!modulePicker || modulesQuery.isLoading || pickedPageModule) return;
    setModulePicker(null);
  }, [modulePicker, modulesQuery.isLoading, pickedPageModule]);
  const fieldName = schema.name as Path<TValues>;
  const { record, readBackControl } = usePickerDraftReadBack(agentEnabled, fieldName);
  const watchedValue = useWatch({ control, name: fieldName });
  const resolvedEntries = useResolvedCmsModuleEntries(
    useMemo(
      () =>
        normalize(watchedValue).flatMap((link) => {
          if (typeof link === "string" || !isCmsLinkStored(link) || cmsStoredLinkRole(link.reference) === "asset") return [];
          const moduleKey = moduleKeyFromReference(link.reference);
          return moduleKey ? [{ reference: moduleKey, id: link.id }] : [];
        }),
      [watchedValue],
    ));
  const resolvedLinks = useResolvedCmsLinks(
    useMemo(
      () => normalize(watchedValue).flatMap((link) => (
        typeof link !== "string" && isCmsLinkStored(link) && cmsStoredLinkRole(link.reference) === "asset" ? [link.id] : []
      )),
      [watchedValue],
    ));
  const nestedSiteLinkIds = useMemo(
    () =>
      [...resolvedEntries.data.values()].flatMap((entry) =>
        entry.entryLink && isCmsLinkStored(entry.entryLink) && cmsStoredLinkRole(entry.entryLink.reference) === "asset" ? [entry.entryLink.id] : [],
      ),
    [resolvedEntries.data],
  );
  const nestedModuleRefs = useMemo(
    () =>
      [...resolvedEntries.data.values()].flatMap((entry) => {
        const link = entry.entryLink;
        if (!link || !isCmsLinkStored(link) || cmsStoredLinkRole(link.reference) === "asset") return [];
        const moduleKey = moduleKeyFromReference(link.reference);
        return moduleKey ? [{ reference: moduleKey, id: link.id }] : [];
      }),
    [resolvedEntries.data],
  );
  const nestedLinks = useResolvedCmsLinks(nestedSiteLinkIds);
  const nestedEntries = useResolvedCmsModuleEntries(nestedModuleRefs);
  const readLinks = () => normalize(getValues(fieldName));
  const writeLinks = (next: CmsLinkSettingValue[]) => {
    while (itemKeys.current.length < next.length) {
      itemKeys.current.push(`${String(schema.name)}-link-${keySequence.current}`);
      keySequence.current += 1;
    }
    if (itemKeys.current.length > next.length) {
      itemKeys.current.length = next.length;
    }
    const value = multiple ? next : (next[0] ?? null);
    setValue(
      fieldName,
      value as PathValue<TValues, Path<TValues>>,
      { shouldDirty: true, shouldTouch: true },
    );
    record(value);
  };
  const pushKey = () => {
    const key = `${String(schema.name)}-link-${keySequence.current}`;
    keySequence.current += 1;
    return key;
  };
  const openDirectHref = (index?: number, value: CmsLinkHrefStored = { href: "", target: "_self" }) => {
    directHrefGuard.current = captureDirectTarget();
    setAnchorEditor({ index, value });
  };
  const closeDirectHref = () => {
    directHrefGuard.current = undefined;
    setAnchorEditor(null);
  };
  const appendOrReplace = (value: CmsEditorLinkValue) => {
    if (multiple) {
      itemKeys.current.push(pushKey());
      writeLinks([...readLinks(), value]);
      return;
    }
    itemKeys.current = [pushKey()];
    writeLinks([value]);
  };
  const currentLink = (index?: number) => {
    const links = readLinks();
    const link = index === undefined ? (multiple ? undefined : links[0]) : links[index];
    return isCmsLinkStored(link) ? link : undefined;
  };
  const writeModuleEntry = (entry: ModuleEntryOption, index?: number) => {
    if (!modules.some((module) => module.key === entry.moduleKey)) return false;
    let reference: `module.${string}`;
    try {
      reference = formatModuleReference(entry.moduleKey);
    } catch {
      return false;
    }
    const current = currentLink(index);
    const link: CmsEditorLink = {
      target: current?.target ?? "_self",
      reference,
      id: entry.id,
    };
    if (!isCmsLinkStored(link)) return false;
    if (index === undefined) {
      appendOrReplace(link);
      return true;
    }
    const next = [...readLinks()];
    if (!next[index]) return false;
    next[index] = link;
    writeLinks(next);
    return true;
  };

  return (
    <FormField
      control={control}
      name={schema.name}
      render={({ field }) => {
        const links = normalize(field.value);
        while (itemKeys.current.length < links.length) {
          itemKeys.current.push(
            `${String(schema.name)}-link-${keySequence.current}`,
          );
          keySequence.current += 1;
        }
        if (itemKeys.current.length > links.length) {
          itemKeys.current.length = links.length;
        }
        const reorder = (from: number, to: number) => {
          const next = [...links];
          const [item] = next.splice(from, 1);
          if (item) next.splice(to, 0, item);
          const [itemKey] = itemKeys.current.splice(from, 1);
          if (itemKey) itemKeys.current.splice(to, 0, itemKey);
          writeLinks(next);
        };
        // Singular link always exposes the add menu (set/replace); plural respects maxItems.
        const canAdd = multiple ? links.length < maximum : true;
        const canCopyItem = multiple && links.length < maximum;
        const openEditor = (
          draft: CmsLinkDraft,
          index: number | undefined,
          title: string,
          description: string,
        ) => {
          pickerGuard.current = captureTarget();
          setEditor({ draft, index, title, description });
        };
        const openModuleLink = (index: number, link: CmsEditorLink) => {
          openEditor(
            linkToDraft(link, "module"),
            index,
            msg("Edit module link"),
            msg("Choose where this link opens."),
          );
        };
        const openSiteLink = (index: number, link: CmsEditorLink) => {
          const resolved = resolvedLinks.data.get(link.id);
          const draft = linkToDraft(link, "link");
          openEditor(
            {
              ...draft,
              title: resolved?.title ?? "",
              href: resolved?.href ?? "",
            },
            index,
            "Edit link",
            msg("Choose where this link opens."),
          );
        };
        return (
          <FormItem>
            <FieldPickerAgent
              enabled={agentEnabled && !disabled && Boolean(siteId) && !linkPicker && !modulePicker && !editor && !anchorEditor}
              field={schema.name} label={schema.label} identity={pickerIdentity} kind="link"
              modes={multiple ? [...(canAdd ? ["append" as const] : []), ...(links.some((link) => isCmsLinkStored(link)) ? ["replaceItem" as const] : [])] : ["set"]}
              items={links.flatMap((link, index) => isCmsLinkStored(link) ? [{ id: itemKeys.current[index]!, label: link.id }] : [])}
              sources={[
                { id: "asset", label: "Site link or asset" },
                ...modules.map((module) => ({ id: `module:${module.key}`, label: module.name })),
                ...(links.some((link) => isCmsLinkStored(link)) ? [{
                  id: "__target", label: multiple ? "Change window target only (replaceItem)" : "Change window target only (set)",
                }] : []),
              ]}
              open={({ mode, itemId, sourceId }, current) => {
                const index = mode === "replaceItem" ? itemKeys.current.indexOf(itemId ?? "") : undefined;
                if (index === -1) return false;
                const issued = captureTarget(current);
                if (!issued()) return false;
                const previous = currentLink(index);
                if (sourceId === "__target") {
                  const targetIndex = multiple ? index : 0;
                  if (!previous || targetIndex === undefined) return false;
                  openEditor(linkToDraft(previous, cmsStoredLinkRole(previous.reference) === "asset" ? "link" : "module"),
                    targetIndex, msg("Edit CMS Link"), msg("Choose where this link opens."));
                } else if (sourceId && sourceId !== "asset") {
                  const moduleKey = sourceId.startsWith("module:") ? sourceId.slice("module:".length) : undefined;
                  if (!moduleKey || !modules.some((module) => module.key === moduleKey)) return false;
                  setModulePicker({ moduleReference: moduleKey, index });
                } else setLinkPicker({ index });
                pickerGuard.current = issued;
                return true;
              }}
            />
            <CmsReferenceValueField
              items={links.map((link, index) => {
                if (typeof link === "string") {
                  return { key: itemKeys.current[index]!, title: link, icon: <Link className="size-4" />, editable: false };
                }
                if (!isCmsLinkStored(link)) {
                  return {
                    key: itemKeys.current[index]!,
                    title: link.href,
                    ...(link.target === "_blank" ? { titleLeading: (
                      <LabelIconTooltip label={t("New window")}>
                        <ExternalLink className="size-3 text-muted-foreground" aria-label={t("New window")} />
                      </LabelIconTooltip>
                    ) } : {}),
                    icon: <Link className="size-4" />,
                  };
                }
                const titleLeading = link.target === "_blank" ? (
                  <LabelIconTooltip label={t("New window")}>
                    <ExternalLink className="size-3 text-muted-foreground" aria-label={t("New window")} />
                  </LabelIconTooltip>
                ) : undefined;
                if (cmsStoredLinkRole(link.reference) === "asset") {
                  const resolved = resolvedLinks.data.get(link.id);
                  const title = resolved?.title?.trim() || link.id;
                  const address = resolved?.href
                    ?? (resolvedLinks.isLoading ? msg("Loading link…") : undefined);
                  const description = joinCmsAddress([address], title);
                  return {
                    key: itemKeys.current[index]!,
                    title,
                    ...(titleLeading ? { titleLeading } : {}),
                    ...(description ? { description } : {}),
                    icon: <Link className="size-4" />,
                  };
                }
                const moduleKey = moduleKeyFromReference(link.reference);
                const resolved = moduleKey
                  ? resolvedEntries.data.get(`${moduleKey}:${link.id}`)
                  : undefined;
                const address = resolved?.href
                  ?? (resolvedEntries.isLoading ? msg("Loading entry…") : undefined);
                const imageUrl = resolved?.image?.url;
                const title = resolved?.label?.trim() || `${moduleKey ?? link.reference} · ${link.id}`;
                const description = joinCmsAddress([
                  address,
                  ...cmsEntryLinkParts(resolved?.entryLink, nestedLinks.data, nestedEntries.data),
                ], title);
                return {
                  key: itemKeys.current[index]!,
                  title,
                  ...(titleLeading ? { titleLeading } : {}),
                  ...(description ? { description } : {}),
                  ...(imageUrl
                    ? { image: { src: cmsAssetBrowserUrl(imageUrl), alt: title } }
                    : {}),
                  icon: <Link className="size-4" />,
                };
              })}
              fieldLabel={schema.label}
              fieldDescription={schema.description}
              required={fieldSchema.required}
              itemLabel="Link"
              multiple={multiple}
              disabled={Boolean(disabled)}
              canAdd={canAdd}
              canCopy={() => canCopyItem}
              addLabel="Add link"
              addMenu={[
                {
                  label: "Direct href",
                  onSelect: () => openDirectHref(),
                },
                {
                  label: "Custom link",
                  onSelect: () => { pickerGuard.current = captureTarget(); setLinkPicker({}); },
                },
                ...(modules.length > 0
                  ? modules.map((module, index) => ({
                      key: `module:${module.key}`,
                      label: module.name,
                      translateLabel: false,
                      separatorBefore: index === 0,
                      onSelect: () => {
                        pickerGuard.current = captureTarget();
                        setModulePicker({ moduleReference: module.key });
                      },
                    }))
                  : [
                      {
                        label: modulesQuery.isLoading
                          ? msg("Modules (loading…)")
                          : modulesQuery.isError
                            ? "Modules unavailable"
                            : "No page modules",
                        separatorBefore: true,
                        disabled: true,
                      },
                    ]),
              ]}
              emptyText={msg("No link added yet.")}
              onCopy={(index) => {
                const source = links[index];
                if (!source || !canCopyItem) return;
                const next = [...links];
                next.splice(index + 1, 0, structuredClone(source));
                itemKeys.current.splice(index + 1, 0, pushKey());
                writeLinks(next);
              }}
              onEdit={(index) => {
                const link = links[index];
                if (!link || typeof link === "string") return;
                if (!isCmsLinkStored(link)) {
                  openDirectHref(index, link);
                  return;
                }
                if (cmsStoredLinkRole(link.reference) === "asset") {
                  openSiteLink(index, link);
                  return;
                }
                openModuleLink(index, link);
              }}
              onRemove={(index) => {
                itemKeys.current.splice(index, 1);
                writeLinks(links.filter((_, candidate) => candidate !== index));
              }}
              onReorder={reorder}
            />
            <CmsAssetSelectorSheet
              open={Boolean(linkPicker)}
              siteId={siteId}
              includeSiteLink
              defaultProviderKey="site-link"
              requireAddress
              readBackControl={readBackControl}
              pickerCurrent={() => pickerGuard.current?.() !== false}
              onOpenChange={(open) => {
                if (!open) { pickerGuard.current = undefined; setLinkPicker(null); }
              }}
              onSelect={(asset) => {
                const id = asset.extensionId || asset.assetId;
                const assetType: unknown = asset.assetType;
                if (!id || typeof assetType !== "string" || !isCmsStoredAssetType(assetType)) return false;
                const index = linkPicker?.index;
                const current = currentLink(index);
                const value: CmsEditorLink = {
                  reference: formatAssetReference(assetType),
                  id,
                  target: current?.target ?? "_self",
                };
                if (!isCmsLinkStored(value)) return false;
                if (index === undefined) appendOrReplace(value);
                else {
                  const next = [...readLinks()];
                  if (!next[index]) return false;
                  next[index] = value;
                  writeLinks(next);
                }
                setLinkPicker(null);
              }}
            />
            <ModuleEntrySelectorSheet
              key={`${pickedPageModule?.key ?? "closed"}:${modulePicker?.index ?? "add"}`}
              open={Boolean(pickedPageModule)}
              siteId={siteId}
              moduleReference={pickedPageModule?.key}
              requirePage
              readBackControl={readBackControl}
              pickerCurrent={() => pickerGuard.current?.() !== false}
              onOpenChange={(open) => {
                if (!open) { pickerGuard.current = undefined; setModulePicker(null); }
              }}
              onSelect={(items) => {
                const selected = items[0];
                if (
                  selected &&
                  pickedPageModule &&
                  selected.moduleKey === pickedPageModule.key
                ) {
                  if (!writeModuleEntry(selected, modulePicker?.index)) return false;
                } else return false;
                setModulePicker(null);
              }}
            />
            {editor ? (
              <CmsLinkDialog
                open
                siteId={siteId}
                lockedType={editor.draft.type}
                targetOnly
                readBackControl={readBackControl}
                pickerCurrent={() => pickerGuard.current?.() !== false}
                initialDraft={editor.draft}
                title={editor.title}
                description={editor.description}
                onOpenChange={(open) => {
                  if (!open) { pickerGuard.current = undefined; setEditor(null); }
                }}
                onSelect={(value) => {
                  if (editor.index === undefined) return false;
                  const next = readLinks();
                  const current = next[editor.index];
                  if (!current || typeof current === "string") return false;
                  next[editor.index] = { ...current, target: value.target };
                  writeLinks(next);
                  setEditor(null);
                  return true;
                }}
              />
            ) : null}
            {anchorEditor ? (
              <DirectHrefDialog
                value={anchorEditor.value}
                pickerCurrent={directHrefGuard.current}
                onChange={(value) => setAnchorEditor((current) => current ? { ...current, value } : current)}
                onCancel={closeDirectHref}
                onConfirm={() => {
                  if (!anchorEditor || !directHrefGuard.current?.() || !isCmsLinkHrefStored(anchorEditor.value)) return;
                  const value = { ...anchorEditor.value, href: anchorEditor.value.href.trim() };
                  if (anchorEditor.index === undefined) appendOrReplace(value);
                  else {
                    const next = readLinks();
                    if (!next[anchorEditor.index]) return;
                    next[anchorEditor.index] = value;
                    writeLinks(next);
                  }
                  closeDirectHref();
                }}
              />
            ) : null}
          </FormItem>
        );
      }}
    />
  );
}

function DirectHrefDialog({
  value,
  pickerCurrent,
  onChange,
  onCancel,
  onConfirm,
}: {
  value: CmsLinkHrefStored;
  pickerCurrent?: PickerGuard;
  onChange: (value: CmsLinkHrefStored) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const hrefValid = isCmsLinkHrefStored(value);
  const current = pickerCurrent?.() !== false;
  return (
    <PageDialog
      open
      title={t("Direct href")}
      description={current ? t("Enter an href beginning with # or javascript:.") : t("This was updated elsewhere. Refresh and try again.")}
      onOpenChange={(open) => { if (!open) onCancel(); }}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onCancel}>{t("Cancel")}</Button>
          <Button type="button" disabled={!hrefValid || !current} onClick={onConfirm}>{t("Confirm")}</Button>
        </>
      }
    >
      <div className="grid gap-4">
        <div className="grid gap-2">
          <Label htmlFor="cms-direct-href">{t("URL")}</Label>
          <Input
            id="cms-direct-href"
            value={value.href}
            onChange={(event) => onChange({ ...value, href: event.target.value })}
            placeholder="#section-id or javascript:..."
            aria-invalid={!hrefValid}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="cms-direct-href-target">{t("Open in")}</Label>
          <Select value={value.target} onValueChange={(target: CmsEditorLink["target"]) => onChange({ ...value, target })}>
            <SelectTrigger id="cms-direct-href-target" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="_self">{t("Same window")}</SelectItem>
              <SelectItem value="_blank">{t("New window")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </PageDialog>
  );
}
