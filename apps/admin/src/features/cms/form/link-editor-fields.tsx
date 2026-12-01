import { useLayoutEffect, useRef } from "react";
import { useComponentAgent } from "@admin/common/agent/components";
import type { PickerGuard } from "@admin/common/agent/picker";
import { definePageAction, type PageAgent } from "@admin/common/agent/runtime";
import { z } from "zod";
import { activeSiteModulesQueryOptions } from "@admin/features/cms/modules/lib/site-modules";
import { t, useExactUiText } from "@admin/common/i18n";
import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@admin/common/ui/button";
import { Label } from "@admin/common/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@admin/common/ui/select";
import { CmsAssetSelectorSheet } from "../assets/components/cms-asset-selector-sheet";
import {
  cmsStoredLinkRole,
  formatAssetReference,
  formatModuleReference,
  moduleKeyFromReference,
  type CmsEditorLink,
} from "./editor-document";
import { cmsModuleKindHasPages } from "../contract/module-kind.ts";
import { cmsLinkAssetType, isCmsStoredAssetType } from "../contract/resource-ref.ts";
import { useResolvedCmsLinks } from "./resource-context";
import {
  ModuleEntrySelectorSheet,
  queryModuleEntryOptions,
  type ModuleEntryOption,
} from "./module-entry-selector";

export function cmsPageModules<T extends { readonly type: string }>(modules: readonly T[]) {
  return modules.filter((module) => cmsModuleKindHasPages(module.type));
}

export type CmsLinkDraft = {
  type: "link" | "module";
  title: string;
  target: CmsEditorLink["target"];
  href: string;
  /** Bare module key for the selector UI; persisted via `formatModuleReference`. */
  reference: string;
  entryId: string;
  linkId: string;
  assetReference: string;
  assetId: string;
  entry?: ModuleEntryOption;
};

const linkDraftKinds = {
  asset: "link",
  module: "module",
  none: "module",
} as const satisfies Record<ReturnType<typeof cmsStoredLinkRole>, CmsLinkDraft["type"]>;

function linkKind(value?: CmsEditorLink): CmsLinkDraft["type"] {
  if (!value) return "link";
  const role = cmsStoredLinkRole(value.reference);
  if (role === "none" && value.reference.startsWith("asset.")) return "link";
  return linkDraftKinds[role];
}

export function linkToDraft(
  value?: CmsEditorLink,
  type: CmsLinkDraft["type"] = value ? linkKind(value) : "link",
): CmsLinkDraft {
  const kind = value ? linkKind(value) : type;
  return {
    type: kind,
    title: "",
    target: value?.target ?? "_self",
    href: "",
    reference: kind === "module" && value ? (moduleKeyFromReference(value.reference) ?? "") : "",
    entryId: kind === "module" && value ? value.id : "",
    linkId: kind === "link" && value ? value.id : "",
    assetReference: kind === "link" && value ? value.reference : "",
    assetId: kind === "link" && value ? value.id : "",
  };
}

export function draftFromModuleEntry(
  entry: ModuleEntryOption,
  base?: Partial<CmsLinkDraft>,
): CmsLinkDraft {
  return {
    type: "module",
    title: entry.presentation?.title ?? entry.id,
    target: base?.target ?? "_self",
    href: entry.page?.fullPath ?? "",
    reference: entry.moduleKey,
    entryId: entry.id,
    linkId: "",
    assetReference: "",
    assetId: "",
    entry,
  };
}

export function draftToLink(draft: CmsLinkDraft): CmsEditorLink | null {
  if (draft.type === "link") {
    const id = draft.assetId || draft.linkId;
    const reference = draft.assetReference.startsWith("asset.") ? draft.assetReference : id ? formatAssetReference(cmsLinkAssetType) : "";
    return id && reference ? { reference: reference as CmsEditorLink["reference"], id, target: draft.target } : null;
  }
  if (!draft.reference || !draft.entryId) return null;
  try {
    return {
      target: draft.target,
      reference: formatModuleReference(draft.reference),
      id: draft.entryId,
    };
  } catch {
    return null;
  }
}

export function linkFromModuleEntry(
  entry: ModuleEntryOption,
  base?: Partial<CmsLinkDraft>,
): CmsEditorLink | null {
  const link = draftToLink(draftFromModuleEntry(entry, base));
  return link && cmsStoredLinkRole(link.reference) === "module" ? link : null;
}

export function isLinkDraftValid(draft: CmsLinkDraft) {
  return Boolean(draftToLink(draft));
}

function FieldLabel({
  children,
  htmlFor,
  required = false,
}: {
  children: string;
  htmlFor?: string;
  required?: boolean;
}) {
  return (
    <Label htmlFor={htmlFor} className="text-base font-medium">
      {children}
      {required ? <span className="ml-1 text-destructive">*</span> : null}
    </Label>
  );
}

/** Editor fields for an asset link or a module entry. */
export function CmsLinkEditorFields({
  value,
  onChange,
  siteId,
  disabled = false,
  onSelectorOpenChange,
  pickerCurrent,
  selectionRevision,
}: {
  value: CmsLinkDraft;
  onChange: Dispatch<SetStateAction<CmsLinkDraft>>;
  siteId: string;
  disabled?: boolean;
  onSelectorOpenChange?: (open: boolean) => void;
  pickerCurrent?: PickerGuard;
  selectionRevision?: string;
}) {
  const exactText = useExactUiText();
  const [selectorOpen, setSelectorOpen] = useState(false);
  const selectionKey = JSON.stringify([siteId, value.type, value.reference, value.entryId, value.assetId, value.linkId, value.target]);
  const currentSelection = useRef(selectionKey);
  const openingSelection = useRef<string | null>(null);
  useLayoutEffect(() => { currentSelection.current = selectionKey; }, [selectionKey]);
  const current = () => openingSelection.current === currentSelection.current && pickerCurrent?.() !== false;
  const assetId = value.type === "link" ? value.assetId || value.linkId : "";
  const assetQuery = useResolvedCmsLinks(assetId ? [assetId] : []);
  const resolvedAsset = assetQuery.data.get(assetId);
  const assetTitle = resolvedAsset?.title ?? "";
  const assetHref = resolvedAsset?.href ?? "";
  useEffect(() => {
    if (!assetId || !assetQuery.hasResult) return;
    onChange((current) => current.type === "link" && (current.assetId || current.linkId) === assetId
      && (current.title !== assetTitle || current.href !== assetHref)
      ? { ...current, title: assetTitle, href: assetHref }
      : current);
  }, [assetId, assetQuery.hasResult, assetTitle, assetHref, onChange]);
  const modulesQuery = useQuery({
    ...activeSiteModulesQueryOptions(siteId),
    enabled: value.type === "module" && Boolean(siteId),
  });
  const modules = cmsPageModules(modulesQuery.data ?? []);
  const defaultModuleKey = modules[0]?.key;
  const selectedModule = modules.find((module) => module.key === value.reference);
  const moduleId = selectedModule?.id ?? "";
  const entryId = value.entryId;
  const entryQuery = useQuery({
    queryKey: entryId
      ? ["cms-module-entry-options", moduleId, "link-entry", entryId]
      : ["cms-module-entry-options", moduleId, "first-active-entry"],
    queryFn: () => queryModuleEntryOptions({
      moduleId,
      ...(entryId
        ? { entryIds: [entryId] }
        : { status: "active", orderBy: [{ field: "sortOrder", direction: "asc" }] }),
      page: 1,
      pageSize: 1,
    }),
    select: (result) => (entryId ? result.items.find((item) => item.id === entryId) : result.items[0]) ?? null,
    enabled: !disabled && value.type === "module" && Boolean(siteId && moduleId) && !value.entry,
  });
  const loadedEntry = entryQuery.isSuccess && !entryQuery.isFetching ? entryQuery.data : undefined;
  const selectedEntry = value.entry ?? (loadedEntry?.moduleKey === value.reference ? loadedEntry : undefined);
  useEffect(() => {
    if (disabled || !siteId || value.type !== "module" || value.reference || !defaultModuleKey) return;
    onChange((current) => current.type === "module" && !current.reference
      ? { ...current, reference: defaultModuleKey }
      : current);
  }, [defaultModuleKey, disabled, onChange, siteId, value.reference, value.type]);
  useEffect(() => {
    if (disabled || !siteId || value.type !== "module" || value.entry || !loadedEntry) return;
    onChange((current) => current.type === "module" && current.reference === loadedEntry.moduleKey && current.entryId === entryId && !current.entry
      ? draftFromModuleEntry(loadedEntry, current)
      : current);
  }, [disabled, entryId, loadedEntry, onChange, siteId, value.entry, value.type]);
  const setSelector = (open: boolean) => {
    openingSelection.current = open ? currentSelection.current : null;
    setSelectorOpen(open);
    onSelectorOpenChange?.(open);
  };
  useEffect(() => {
    if (!selectorOpen || value.type !== "module" || modulesQuery.isLoading || selectedModule) return;
    setSelector(false);
  }, [modulesQuery.isLoading, selectedModule, selectorOpen, value.type]);
  const selectModule = (reference: string) => {
    if (!modules.some((module) => module.key === reference)) return false;
    onChange({ ...value, reference, title: "", href: "", entryId: "", entry: undefined });
    return true;
  };
  useComponentAgent("resourceField", () => {
    const context = { resourceKind: value.type === "link" ? "asset" : "moduleEntry",
      purpose: "Link draft", selectedModule: selectedModule?.key ?? null, selectionRevision: selectionRevision ?? null };
    const revision = z.strictObject({ selectionRevision: z.uuid() });
    const actions: Record<string, PageAgent["actions"][string]> = {};
    if (value.type === "module" && modules.length) actions.selectModule = definePageAction({
      interfaceOnly: true, description: "Choose the page module for the current link. Read available modules with inspect.",
      input: revision.extend({ moduleKey: z.string().min(1).max(160) }),
      run: ({ moduleKey, selectionRevision: observed }) => ({
        status: observed === selectionRevision && pickerCurrent?.() !== false && selectModule(moduleKey) ? "ok" : "unavailable",
      }),
    });
    actions.inspect = definePageAction({
      readOnly: true, description: "Read the link resource field and available page modules. Use nextModuleOffset to continue.",
      input: z.strictObject({ moduleOffset: z.number().int().min(0).optional() }),
      run: ({ moduleOffset = 0 }) => ({ status: "ok", output: {
        ...context, modules: modules.slice(moduleOffset, moduleOffset + 40).map((module) => ({ id: module.key, label: module.name })),
        nextModuleOffset: moduleOffset + 40 < modules.length ? moduleOffset + 40 : null,
      } }),
    });
    if (!selectorOpen && siteId && (value.type === "link" || (selectedModule && !entryQuery.isLoading))) {
      actions.openPicker = definePageAction({
        interfaceOnly: true, description: "Open the resource picker inside the current link dialog.",
        input: revision,
        run: ({ selectionRevision: observed }) => {
          if (observed !== selectionRevision || pickerCurrent?.() === false) return { status: "unavailable" };
          setSelector(true);
          return { status: "ok" };
        },
      });
    }
    return { context, actions };
  }, !disabled && Boolean(selectionRevision));
  return (
    <>
      <div className="grid gap-4">
        {value.type === "link" ? (
          <div className="grid gap-2">
            <FieldLabel required>{t("Link")}</FieldLabel>
            <Button
              type="button"
              variant="outline"
              className="w-full justify-start"
              disabled={disabled || !siteId}
              onClick={() => setSelector(true)}
            >
              {value.title || (value.assetId || value.linkId ? value.assetId || value.linkId : t("Select link"))}
            </Button>
            {value.href ? <p className="text-sm text-muted-foreground">{value.href}</p> : null}
          </div>
        ) : (
          <>
            <div className="grid gap-2">
              <FieldLabel required>{t("Page module")}</FieldLabel>
              <Select
                disabled={disabled || modulesQuery.isLoading || modules.length === 0}
                value={selectedModule ? value.reference : ""}
                onValueChange={(reference) => { selectModule(reference); }}
              >
                <SelectTrigger className="w-full" aria-label={t("Page module")}>
                  <SelectValue
                    placeholder={
                      modulesQuery.isLoading
                        ? t("Loading modules…")
                        : modulesQuery.isError
                          ? t("Modules unavailable")
                          : modules.length === 0
                            ? t("No page modules")
                            : t("Page module")
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {modules.map((module) => (
                    <SelectItem key={module.id} value={module.key}>
                      {exactText(module.name)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <FieldLabel required>{t("Module entry")}</FieldLabel>
              <Button
                type="button"
                variant="outline"
                className="w-full justify-start"
                disabled={disabled || !selectedModule || entryQuery.isLoading}
                onClick={() => setSelector(true)}
              >
                {selectedEntry?.presentation.title ??
                  (entryQuery.isLoading
                    ? t("Loading module entries...")
                    : entryId
                      ? `${value.reference} · ${entryId}`
                      : loadedEntry === null
                        ? t("No entries")
                        : t("Select entry"))}
              </Button>
            </div>
          </>
        )}
      </div>
      {value.type === "link" && selectorOpen ? (
        <CmsAssetSelectorSheet
          open
          siteId={siteId}
          includeSiteLink
          defaultProviderKey="site-link"
          requireAddress
          pickerCurrent={current}
          onOpenChange={setSelector}
          onSelect={(asset) => {
            const id = asset.extensionId || asset.assetId;
            const assetType: unknown = asset.assetType;
            if (!id || typeof assetType !== "string" || !isCmsStoredAssetType(assetType)) return false;
            onChange({
              ...value,
              type: "link",
              linkId: id,
              assetId: id,
              assetReference: formatAssetReference(assetType),
              title: asset.title || id,
              href: asset.delivery?.url || asset.resourceId || "",
            });
            setSelector(false);
          }}
        />
      ) : null}
      {selectorOpen && value.type === "module" && selectedModule ? (
        <ModuleEntrySelectorSheet
          open
          siteId={siteId}
          moduleReference={value.reference}
          requirePage
          pickerCurrent={current}
          initial={selectedEntry ? [selectedEntry] : undefined}
          onOpenChange={setSelector}
          onSelect={(items) => {
            const selected = items[0];
            if (!selected || selected.moduleKey !== value.reference) return false;
            onChange(draftFromModuleEntry(selected, value));
            setSelector(false);
          }}
        />
      ) : null}
    </>
  );
}
