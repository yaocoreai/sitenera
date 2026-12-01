import { ResourcePickerAgent, type PickerGuard } from "@admin/common/agent/picker";
import type { PageActionResult } from "@admin/common/agent/runtime";
import { activeSiteModulesQueryOptions, listSiteTemplateOptions, siteTemplateNames } from "@admin/features/cms/modules/lib/site-modules";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { cmsModuleKindHasPages } from "../../contract/module-kind.ts";
import { Button } from "@admin/common/ui/button";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { ModuleEntryBrowser } from "./module-entry-browser";
import type { ModuleEntryOption } from "./types";
import { t } from "@admin/common/i18n";

export function ModuleEntrySelectorSheet({
  open,
  onOpenChange,
  siteId,
  moduleReference,
  moduleId: fixedModuleId,
  requirePage = false,
  multiple = false,
  maximum = Infinity,
  allowEmpty = false,
  initial = [],
  onSelect,
  pickerCurrent,
  readBackControl,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  siteId: string;
  moduleReference?: string;
  moduleId?: string;
  requirePage?: boolean;
  multiple?: boolean;
  maximum?: number;
  allowEmpty?: boolean;
  initial?: ModuleEntryOption[];
  onSelect: (items: ModuleEntryOption[]) => void | boolean;
  pickerCurrent?: PickerGuard;
  readBackControl?: () => PageActionResult["readBackControl"];
}) {
  const modulesQuery = useQuery({
    ...activeSiteModulesQueryOptions(siteId),
    enabled: open && Boolean(siteId),
  });
  const modules = modulesQuery.data ?? [];
  const activeModule = moduleReference
    ? modules.find((module) => module.key === moduleReference)
    : fixedModuleId
      ? modules.find((module) => module.id === fixedModuleId)
      : undefined;
  const selectionIdentity = JSON.stringify([open, siteId, moduleReference, fixedModuleId, requirePage, multiple]);
  const initialSelection = () => new Map(initial.map((item) => [`${item.moduleKey}:${item.id}`, item]));
  const [selection, setSelection] = useState(() => ({ identity: selectionIdentity, items: initialSelection() }));
  const selected = selection.identity === selectionIdentity ? selection.items : initialSelection();
  if (selection.identity !== selectionIdentity) setSelection({ identity: selectionIdentity, items: selected });
  const setSelected = (items: Map<string, ModuleEntryOption>) => setSelection({ identity: selectionIdentity, items });
  const pageModule = Boolean(activeModule && cmsModuleKindHasPages(activeModule.type));
  const templatesQuery = useQuery({
    queryKey: ["cms", "site-template-options", siteId],
    queryFn: () => listSiteTemplateOptions(siteId),
    enabled: open && Boolean(siteId) && pageModule,
  });
  const templateNames = useMemo(
    () => siteTemplateNames(templatesQuery.data ?? []),
    [templatesQuery.data],
  );
  const templateNamesReady = !pageModule || templatesQuery.isSuccess || templatesQuery.isError;
  const associatedKey =
    moduleReference?.trim() ||
    activeModule?.key ||
    fixedModuleId ||
    "";
  const associatedName = activeModule?.name || associatedKey || "Module";
  const sheetTitle = associatedKey
    ? t("Select {label}", { label: associatedName })
    : t("Select Module entries");
  const sheetDescription = associatedKey
    ? t("Search and filter entries for {name} ({key}). Only stable CMS references are saved.", { name: associatedName, key: associatedKey })
    : t("Search and filter current Entry data. Only stable CMS references are saved.");

  const cancel = () => onOpenChange(false);
  const selectionChanged = () => {
    const baseline = initialSelection();
    return selected.size !== baseline.size || [...selected.keys()].some((key) => !baseline.has(key));
  };
  const apply = () => {
    if (!open || !activeModule || (!selected.size && !allowEmpty) || selected.size > (multiple ? maximum : 1) || pickerCurrent?.() === false) return false;
    if (onSelect([...selected.values()]) === false) return false;
    onOpenChange(false);
    return true;
  };

  return (
    <PageSheet
      open={open}
      agentClose={{ blocked: () => selectionChanged() ? "unsaved_form_draft" : undefined }}
      onOpenChange={onOpenChange}
      size="browser"
      title={sheetTitle}
      description={sheetDescription}
      bodyClassName="flex flex-col gap-4 px-4"
      footerClassName="justify-end"
      footer={(
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("Cancel")}</Button>
          <Button
            type="button"
            disabled={selected.size === 0 && !allowEmpty}
            onClick={() => { apply(); }}
          >
            {selected.size
              ? t("Confirm selection ({count})", { count: selected.size })
              : t("Confirm selection")}
          </Button>
        </>
      )}
    >
      {(!activeModule || !templateNamesReady) && <ResourcePickerAgent
        kind="moduleEntry" target={{ siteId, module: associatedKey }} scope="picker"
        status={modulesQuery.isError || (!activeModule && modulesQuery.isSuccess) ? "error" : "loading"}
        multiple={multiple} maximum={maximum} candidates={[]} selected={[]}
        setSelection={() => {}} apply={apply} cancel={cancel}
      />}
      {modulesQuery.isError && modulesQuery.data === undefined ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">
          <span>{t("Modules could not be loaded.")}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void modulesQuery.refetch()}
          >
            {t("Retry")}</Button>
        </div>
      ) : null}
      {!activeModule && modulesQuery.isSuccess ? (
        <div className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">
          {t("Module unavailable: {id}", { id: moduleReference ?? fixedModuleId ?? "unknown" })}
        </div>
      ) : null}
      {activeModule && !templateNamesReady ? (
        <div className="text-sm text-muted-foreground">{t("Loading module entries...")}</div>
      ) : null}
      {activeModule && templateNamesReady ? (
        <ModuleEntryBrowser
          key={activeModule.id}
          siteId={siteId}
          moduleId={activeModule.id}
          enabled={open}
          requirePage={requirePage}
          defaultStatus="active"
          showSortOrderColumn={false}
          enableRowSelection
          initialFilterVisible={false}
          filterUrlQuery={false}
          picker={{ apply, cancel, allowEmpty, current: pickerCurrent, readBackControl }}
          multiple={multiple}
          maximum={maximum}
          selected={selected}
          onSelectedChange={setSelected}
          routePrefix={activeModule.routePrefix}
          defaultTemplateKey={activeModule.defaultTemplateKey}
          templateNames={templateNames}
        />
      ) : null}
    </PageSheet>
  );
}
