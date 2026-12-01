import { operationFailure, type OperationControl, type OperationResult } from "@admin/common/agent/operations";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { MoreHorizontal, Plus } from "lucide-react";
import { toast } from "sonner";

import { useAppDataBatch } from "@admin/common/data";
import type { FormFieldOption } from "@admin/common/form/types";
import type { TemplateSelectFieldProps } from "../../theme/components/template-select-control";
import type { AppTableColumnDef } from "@admin/common/table";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { Button } from "@admin/common/ui/button";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { ModuleEntryBrowser, buildFixedPropertyChanges, type ModuleEntryOption } from "../../form";
import { moduleEntryOptionsRefreshFilter, moduleEntryTableKey } from "../../form/module-entry-selector/module-entry-query-keys";
import type { SiteModuleRow } from "../lib/site-module";
import type { SiteModuleEntryRow } from "./site-module-entry-columns";
import { WarmSheet, type WarmPage } from "../../warm/warm-sheet";
import { SiteModuleEntrySheet } from "./site-module-entry-edit-sheet";
import { SiteModuleEntryBatchSheet } from "./site-module-entry-batch-sheet";
import { entryBatchLocaleSeo, entryBatchPageSeo, entryBatchUpdate, type EntryBatchPatch } from "../lib/site-module-entry-batch";
import { cmsApi } from "@admin/api/modules/cms";
import { cmsEntryApi, type CmsEntryReorder } from "@admin/api/modules/cms-entry";
import { cmsFieldApi } from "@admin/api/modules/cms-field";
import { invalidateResolveCache } from "@admin/common/query/resolve-cached";
import { forgetSiteModules, listAllModuleProperties, siteModulesQueryPrefix } from "../lib/site-modules";
import { t, msg } from "@admin/common/i18n";
import { usePageAgent, type PageActionResult } from "@admin/common/agent/runtime";
import type { EntryPageState } from "../agent/context";
import type { CmsRecordStatus } from "../../contract/record-status.ts";

async function refreshSiteModuleEntries(
  queryClient: QueryClient,
  moduleId: string,
  reorderedParent?: string | null,
) {
  await Promise.all([
    queryClient.invalidateQueries(moduleEntryOptionsRefreshFilter(moduleId, reorderedParent)),
    queryClient.invalidateQueries({
      queryKey: ["cms", "site-module-entries", moduleId],
    }),
    invalidateResolveCache(queryClient, ["cms-entry"]),
  ]);
}

function refreshSiteModuleList(queryClient: QueryClient, siteId: string) {
  forgetSiteModules(siteId);
  return queryClient.invalidateQueries({ queryKey: siteModulesQueryPrefix(siteId) });
}

type Props = {
  module: SiteModuleRow;
  modules: readonly SiteModuleRow[];
  templateField: TemplateSelectFieldProps;
  templateOptions?: FormFieldOption[];
  templateNames?: Readonly<Record<string, string>>;
  canCreate: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  onPreview?: (entry: ModuleEntryOption) => void;
  onDecorate?: (entry: ModuleEntryOption) => void;
};

export function SiteModuleEntryManagement({
  module,
  modules,
  templateField,
  templateOptions = [],
  templateNames = {},
  canCreate,
  canUpdate,
  canDelete,
  onPreview,
  onDecorate,
}: Props) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const {
    pending: batchPending,
    isLocked: batchLocked,
    selection: batchSelection,
    run: runBatch,
    guard: guardBatch,
  } = useAppDataBatch();
  const interaction = useRef({
    reorder: false,
    editor: false,
    pending: false,
    batch: false,
  });
  const openingEntry = useRef(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [entryProperties, setEntryProperties] = useState(false);
  const [editing, setEditing] = useState<SiteModuleEntryRow>();
  const [parentFilterId, setParentFilterId] = useState<string>();
  const [createdEntryId, setCreatedEntryId] = useState<string>();
  const [pendingEntryId, setPendingEntryId] = useState<string | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [warmScope, setWarmScope] = useState<{ pages: WarmPage[]; batch?: boolean }>();
  const entryNeedsDefinitions = entryProperties || (editorOpen && !editing);
  const definitionsQuery = useQuery({
    queryKey: ["cms", "field", module.siteId, module.id],
    queryFn: () => listAllModuleProperties(module.siteId, module.id),
    enabled: entryNeedsDefinitions || batchOpen,
  });
  const definitions = definitionsQuery.data ?? [];
  const [batchTargets, setBatchTargets] = useState<ModuleEntryOption[]>([]);
  const [selected, setSelected] = useState<Map<string, ModuleEntryOption>>(
    () => new Map(),
  );
  useEffect(() => {
    setSelected(new Map());
    setWarmScope(undefined);
    setEditorOpen(false);
    setEntryProperties(false);
    setEditing(undefined);
    setParentFilterId(undefined);
    setCreatedEntryId(undefined);
    setPendingEntryId(null);
    setBatchOpen(false);
    setBatchTargets([]);
  }, [module.id]);
  const remove = useMutation({
    mutationFn: (entry: SiteModuleEntryRow) =>
      cmsEntryApi.delete({ entryId: entry.id, expectedRevision: entry.revision }),
    onSuccess: async (_result, entry) => {
      await refreshSiteModuleEntries(queryClient, entry.moduleId);
      await refreshSiteModuleList(queryClient, module.siteId);
      if (editing?.id === entry.id) {
        setEditorOpen(false);
        setEditing(undefined);
      }
      setSelected((current) => {
        const next = new Map(current);
        for (const [key, item] of current)
          if (item.id === entry.id) next.delete(key);
        return next;
      });
      toast.success(t("Entry deleted"));
    },
    onError: (error) =>
      toast.error(
        error instanceof Error ? t(error.message) : t("Failed to delete entry"),
      ),
    onSettled: () => setPendingEntryId(null),
  });
  const copy = useMutation({
    mutationFn: ({ entryId }: { entryId: string; moduleId: string }) =>
      cmsEntryApi.copy({ entryId: entryId }),
    onSuccess: async (_result, { moduleId }) => {
      await refreshSiteModuleEntries(queryClient, moduleId);
      await refreshSiteModuleList(queryClient, module.siteId);
      toast.success(t("Entry copied"));
    },
    onError: (error) =>
      toast.error(
        error instanceof Error ? t(error.message) : t("Failed to copy entry"),
      ),
    onSettled: () => setPendingEntryId(null),
  });
  const reorder = useMutation({
    onMutate: () => toast.loading(t("Saving entry order…")),
    mutationFn: async ({
      pageEntries,
      moduleId,
      direction,
      movedId,
      scope,
    }: {
      pageEntries: ModuleEntryOption[];
      moduleId: string;
      direction: "asc" | "desc";
      movedId: string;
      scope?: Pick<CmsEntryReorder, "parentEntryId" | "createdAtDirection" | "categoryList">;
    }) => {
      const index = pageEntries.findIndex((entry) => entry.id === movedId);
      const afterEntryId = pageEntries[index + 1]?.id;
      const beforeEntryId = pageEntries[index - 1]?.id;
      if (index < 0) return { saved: false, anchor: 0, located: false };
      return cmsEntryApi.reorder({
        moduleId,
        entryId: movedId,
        direction,
        ...scope,
        ...(afterEntryId ? { afterEntryId } : {}),
        ...(beforeEntryId ? { beforeEntryId } : {}),
      });
    },
    onSuccess: async (result, { moduleId, scope }, toastId) => {
      if (result.saved) toast.success(t("Entry order saved"), { id: toastId });
      else toast.dismiss(toastId);
      if (scope?.categoryList) {
        await queryClient.invalidateQueries({ queryKey: moduleEntryTableKey(moduleId, scope.categoryList) });
      } else if (result.saved || scope?.parentEntryId !== undefined) {
        await refreshSiteModuleEntries(queryClient, moduleId, scope?.parentEntryId);
      }
    },
    onError: (error, { moduleId }, toastId) => {
      toast.error(
        error instanceof Error ? t(error.message) : t("Failed to reorder entries"),
        { id: toastId },
      );
      void refreshSiteModuleEntries(queryClient, moduleId).catch(() => {});
    },
  });
  useEffect(() => {
    if (!reorder.isPending) return;
    const confirmRefresh = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", confirmRefresh);
    return () => window.removeEventListener("beforeunload", confirmRefresh);
  }, [reorder.isPending]);
  const openEditor = useCallback(async (entryId: string, signal?: AbortSignal): Promise<PageActionResult> => {
    if (!canUpdate || batchLocked() || openingEntry.current || interaction.current.pending ||
        interaction.current.editor || interaction.current.reorder || interaction.current.batch) {
      return { status: "unavailable" };
    }
    openingEntry.current = true;
    setPendingEntryId(entryId);
    try {
      const entry = await cmsEntryApi.read({ entryId }, signal);
      signal?.throwIfAborted();
      if (entry.id !== entryId || entry.moduleId !== module.id || entry.siteId !== module.siteId ||
          batchLocked() || interaction.current.editor || interaction.current.reorder || interaction.current.batch) {
        return { status: "unavailable" };
      }
      setEditing(entry);
      setEditorOpen(true);
      return { status: "ok", output: { panel: "entry-editor", entryId } };
    } finally {
      openingEntry.current = false;
      setPendingEntryId(null);
    }
  }, [batchLocked, canUpdate, module.id, module.siteId]);
  const actionColumn = useMemo<AppTableColumnDef<ModuleEntryOption>[]>(
    () =>
      canCreate || canUpdate || canDelete || onPreview || onDecorate
        ? [
            {
              id: "actions",
              header: "Actions",
              size: 72,
              enableHiding: false,
              meta: { pin: "right", label: "Actions" },
              cell: ({ row }) => {
                const item = row.original;
                if (reorder.isPending || batchPending || batchOpen || pendingEntryId === item.id)
                  return null;
                return (
                  <div
                    className="flex justify-start"
                    onClick={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                  >
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8"
                      >
                        <MoreHorizontal className="size-4" />
                        <span className="sr-only">{t("Open entry actions")}</span>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
                      {onPreview && item.page?.fullPath ? (
                        <DropdownMenuItem onClick={() => onPreview(item)}>
                          {t("Preview")}
                        </DropdownMenuItem>
                      ) : null}
                      {onDecorate ? (
                        <DropdownMenuItem onClick={() => onDecorate(item)}>
                          {t("Decorate")}
                        </DropdownMenuItem>
                      ) : null}
                      {item.page && (
                        <DropdownMenuItem onSelect={() => {
                          if (item.page) setWarmScope({ pages: [{ id: item.page.id, path: item.page.fullPath }] });
                        }}>{t("Warm up")}</DropdownMenuItem>
                      )}
                      {canUpdate ? (
                        <DropdownMenuItem
                          onClick={async () => {
                            try {
                              await openEditor(item.id);
                            } catch (error) {
                              toast.error(
                                error instanceof Error
                                  ? error.message
                                  : t("Failed to load entry"),
                              );
                            }
                          }}
                        >
                          {t("Edit")}</DropdownMenuItem>
                      ) : null}
                      {canCreate ? (
                        <DropdownMenuItem
                          onClick={() => {
                            if (batchLocked()) return;
                            setPendingEntryId(item.id);
                            copy.mutate({ entryId: item.id, moduleId: module.id });
                          }}
                        >
                          {t("Copy")}</DropdownMenuItem>
                      ) : null}
                      {canDelete && item.page?.fullPath !== "/" ? (
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onClick={() => {
                            if (batchLocked()) return;
                            const title = item.presentation?.title ?? item.id;
                            void guardBatch(async () => {
                              if (
                                !(await confirm({
                                  title: msg("Delete module entry?"),
                                  description: t("Delete {title}? Child entries or module references block deletion.", { title: title }),
                                  variant: "destructive",
                                }))
                              )
                                return;
                              let started = false;
                              try {
                                setPendingEntryId(item.id);
                                const entry = await cmsEntryApi.read({ entryId: item.id });
                                started = true;
                                await remove.mutateAsync(entry);
                              } catch (error) {
                                if (started) return;
                                setPendingEntryId(null);
                                toast.error(
                                  error instanceof Error
                                    ? error.message
                                    : t("Failed to delete entry"),
                                );
                              }
                            });
                          }}
                        >
                          {t("Delete")}</DropdownMenuItem>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  </div>
                );
              },
            },
          ]
        : [],
    [batchLocked, batchOpen, batchPending, canCreate, canDelete, canUpdate, confirm, copy, guardBatch, module.id, onDecorate, onPreview, openEditor, pendingEntryId, remove, reorder.isPending],
  );
  interaction.current = {
    reorder: reorder.isPending,
    editor: editorOpen,
    pending: pendingEntryId !== null,
    batch: batchOpen,
  };
  const batchBusy = batchPending || pendingEntryId !== null || reorder.isPending || editorOpen || batchOpen;
  const selectedPages = [...selected.values()].flatMap(({ page }) => page ? [{ id: page.id, path: page.fullPath }] : []);
  const openCreate = () => {
    if (!canCreate || batchBusy || batchLocked() || openingEntry.current) return false;
    setEditing(undefined);
    setEditorOpen(true);
    return true;
  };
  const openBatchUpdate = () => {
    if (!canUpdate || !selected.size || batchLocked() || batchBusy || openingEntry.current) return false;
    setBatchTargets([...selected.values()]);
    setBatchOpen(true);
    return true;
  };
  const selectionVersion = useMemo(() => crypto.randomUUID(), [selected]);
  usePageAgent<EntryPageState>((page) => page.moduleId === module.id && page.siteId === module.siteId ? {
      module: { id: module.id, key: module.key, name: module.name, type: module.type, status: module.status, visibility: module.visibility },
      selectedEntries: [...selected.values()].map(({ id, presentation, status, page }) => ({
        id, title: presentation?.title, status, page: page ?? null,
      })),
      selectionVersion,
      editingEntry: editorOpen && editing
        ? { id: editing.id, title: editing.display, status: editing.status, page: editing.page ?? null }
        : undefined,
      editorOpen,
      batchOpen,
      busy: batchBusy,
      readStoredEntry: async (entryId, signal) => {
        signal.throwIfAborted();
        const entry = await cmsEntryApi.read({ entryId });
        signal.throwIfAborted();
        return entry.siteId === module.siteId && entry.moduleId === module.id ? entry : undefined;
      },
      canUpdate, canCreate, openCreate,
      openEditor,
      openBatchUpdate,
    } : undefined);
  const updateSelectedStatus = (status: CmsRecordStatus) => {
    const items = [...selected.values()];
    if (!items.length || !canUpdate || batchBusy || batchLocked()) return;
    const targets = items.filter((item) => item.status !== status);
    const action = status === "active" ? "Enable" : "Disable";
    if (!targets.length) {
      toast.info(
        status === "active"
          ? t("Selected entries are already active")
          : t("Selected entries are already inactive"),
      );
      return;
    }
    void runBatch({
      items: targets,
      confirm: () =>
        confirm({
          title: t("{action} selected entries?", { action: t(action) }),
          description: t(
            targets.length === 1
              ? action === "Enable" ? msg("Enable 1 entry?") : msg("Disable 1 entry?")
              : action === "Enable" ? msg("Enable {count} entries?") : msg("Disable {count} entries?"),
            { count: targets.length },
          ),
        }),
      prepare: (pendingItems) =>
        interaction.current.reorder || interaction.current.editor || interaction.current.pending
          ? []
          : pendingItems,
      execute: async (item) => {
        const entry = await cmsEntryApi.read({ entryId: item.id });
        if (entry.status === status) return { id: item.id, updated: false };
        await cmsEntryApi.update({ entryId: entry.id,
          expectedRevision: entry.revision,
          status,
        });
        return { id: item.id, updated: true };
      },
      onSettled: async (succeeded, failure) => {
        let message = failure
          ? failure.error instanceof Error
            ? failure.error.message
            : t(action === "Enable" ? msg("Failed to enable {name}") : msg("Failed to disable {name}"), { name: failure.item.presentation?.title ?? failure.item.id })
          : undefined;
        try {
          await refreshSiteModuleEntries(queryClient, module.id);
        } catch (error) {
          message ??= error instanceof Error ? t(error.message) : t("Failed to refresh entries");
        }
        if (!succeeded.length && !message) return;
        const changed = new Set(succeeded.map((item) => item.id));
        setSelected((current) => {
          if (!changed.size) return current;
          const next = new Map(current);
          for (const [key, item] of current)
            if (changed.has(item.id)) next.set(key, { ...item, status });
          return next;
        });
        const updated = succeeded.filter((item) => item.updated).length;
        const unchanged = succeeded.length - updated;
        if (updated)
          toast.success(t(
            updated === 1
              ? action === "Enable" ? msg("Enabled 1 entry") : msg("Disabled 1 entry")
              : action === "Enable" ? msg("Enabled {count} entries") : msg("Disabled {count} entries"),
            { count: updated },
          ));
        else if (!message && unchanged)
          toast.info(
            status === "active"
              ? t("Selected entries are already active")
              : t("Selected entries are already inactive"),
          );
        if (message) toast.error(message);
      },
    });
  };
  const deleteSelected = () => {
    const items = [...selected.values()];
    if (!items.length || !canDelete || batchBusy || batchLocked()) return;
    if (items.some((item) => item.page?.fullPath === "/")) {
      toast.error(t("CMS home page cannot be deleted"));
      return;
    }
    void runBatch({
      items,
      confirm: () =>
        confirm({
          title: msg("Delete selected module entries?"),
          description: t("Delete {length} {entity}? Child entries or module references block deletion.", { length: items.length, entity: items.length === 1 ? t("Entry") : t("Entries") }),
          variant: "destructive",
        }),
      prepare: (pendingItems) =>
        interaction.current.reorder || interaction.current.editor || interaction.current.pending
          ? []
          : pendingItems,
      execute: async (item) => {
        const entry = await cmsEntryApi.read({ entryId: item.id });
        await cmsEntryApi.delete({ entryId: entry.id, expectedRevision: entry.revision });
        return item.id;
      },
      onSettled: async (succeeded, failure) => {
        let message = failure
          ? failure.error instanceof Error
            ? failure.error.message
            : t("Failed to delete {target}", { target: failure.item.presentation?.title ?? failure.item.id })
          : undefined;
        try {
          await refreshSiteModuleEntries(queryClient, module.id);
          await refreshSiteModuleList(queryClient, module.siteId);
        } catch (error) {
          message ??= error instanceof Error ? t(error.message) : t("Failed to refresh entries");
        }
        if (succeeded.length) {
          const removed = new Set(succeeded);
          setSelected((current) => {
            const next = new Map(current);
            for (const [key, item] of current) if (removed.has(item.id)) next.delete(key);
            return next;
          });
          toast.success(t("Deleted {length} {entity}", { length: succeeded.length, entity: succeeded.length === 1 ? t("Entry") : t("Entries") }));
        }
        if (message) toast.error(message);
      },
    });
  };
  const applySelectedBatch = async (patch: EntryBatchPatch, control: OperationControl): Promise<OperationResult> => {
    const items = batchTargets;
    if (!items.length || !canUpdate || !control.isCurrent()) return { outcome: "cancelled" };
    if (batchLocked()) {
      toast.error(t("Couldn't update entries because another edit is in progress."));
      return { outcome: "rejected", issues: [{ code: "busy", message: "Another entry edit is in progress." }] };
    }
    const propertyDefinitions = definitions.filter((definition) =>
      definition.ownerId === module.id &&
      definition.targetType === "siteModuleEntry" &&
      definition.status === "active" &&
      patch.properties !== undefined &&
      Object.hasOwn(patch.properties, definition.key),
    );
    const pageSeoById = new Map<string, { includeInSitemap: boolean; noindex: boolean; content: Readonly<Record<string, unknown>> | null }>();
    if (patch.seo && (patch.seo.includeInSitemap !== undefined || patch.seo.noindex !== undefined || patch.seo.content !== undefined)) {
      let pages;
      try {
        pages = await cmsApi.seo.page.list();
      } catch (error) {
        return operationFailure(error, false);
      }
      for (const page of pages) {
        pageSeoById.set(page.pageId, {
          includeInSitemap: page.includeInSitemap,
          noindex: page.noindex,
          content: page.content,
        });
      }
    }
    if (!control.isCurrent()) return { outcome: "cancelled" };
    const writesByEntry = new Map<string, string[]>();
    let failedItemId: string | undefined;
    let failure: OperationResult | undefined;
    let nextWriteStarted = false;
    function startWrite() {
      control.signal?.throwIfAborted();
      nextWriteStarted = true;
    }
    function markWrite(id: string, stage: string) {
      const stages = writesByEntry.get(id) ?? [];
      writesByEntry.set(id, [...stages, stage]);
      nextWriteStarted = false;
    }
    const result = await runBatch({
      items,
      prepare: (pendingItems) =>
        interaction.current.reorder || interaction.current.editor || interaction.current.pending
          ? []
          : pendingItems,
      execute: async (item) => {
        nextWriteStarted = false;
        if (control.signal?.aborted) throw control.signal.reason;
        const entry = await cmsEntryApi.read({ entryId: item.id });
        if (control.signal?.aborted) throw control.signal.reason;
        const update = entryBatchUpdate(entry, patch);
        if (update) {
          startWrite();
          await cmsEntryApi.update(update);
          markWrite(entry.id, "entry");
        }
        let propertiesUpdated = false;
        if (patch.properties && propertyDefinitions.length) {
          const current = await cmsFieldApi.read({ ownerType: "siteModuleEntry", ownerId: entry.id });
          const changes = buildFixedPropertyChanges(propertyDefinitions, patch.properties, current.fields);
          if (Object.keys(changes).length) {
            startWrite();
            await cmsFieldApi.save({
              ownerType: "siteModuleEntry",
              ownerId: entry.id,
              expectedRevision: current.revision,
              values: changes,
            });
            markWrite(entry.id, "properties");
            propertiesUpdated = true;
          }
        }
        let seoUpdated = false;
        if (patch.seo) {
          if (!entry.page) throw new Error(msg("This entry has no page."));
          const nextPage = entryBatchPageSeo(
            pageSeoById.get(entry.page.id) ?? { includeInSitemap: true, noindex: false, content: null },
            patch.seo,
          );
          if (nextPage) {
            startWrite();
            await cmsApi.seo.page.save({ pageId: entry.page.id, ...nextPage });
            markWrite(entry.id, "seo");
            seoUpdated = true;
          }
          if (patch.seo.locales) {
            const locales = await cmsApi.seo.locale.list({ pageId: entry.page.id });
            const savedByLocale = new Map(locales.map((item) => [item.locale, item]));
            for (const [locale, localePatch] of Object.entries(patch.seo.locales)) {
              const nextLocale = entryBatchLocaleSeo(savedByLocale.get(locale), localePatch);
              if (!nextLocale) continue;
              startWrite();
              await cmsApi.seo.locale.save({ pageId: entry.page.id, locale, ...nextLocale });
              markWrite(entry.id, `seo:${locale}`);
              seoUpdated = true;
            }
          }
        }
        return { id: entry.id, updated: Boolean(update) || propertiesUpdated || seoUpdated };
      },
      onSettled: async (succeeded, failedEntry) => {
        if (failedEntry) {
          failedItemId = failedEntry.item.id;
          failure = control.signal?.aborted && !nextWriteStarted
            ? { outcome: "cancelled" }
            : operationFailure(failedEntry.error, nextWriteStarted);
        }
        control.report(batchOutcome(succeeded));
        let message = failedEntry
          ? failedEntry.error instanceof Error
            ? t(failedEntry.error.message)
            : t("Failed to update {name}", { name: failedEntry.item.presentation?.title ?? failedEntry.item.id })
          : undefined;
        if (!succeeded.length && !failedEntry) message = t("Couldn't update entries because another edit is in progress.");
        try {
          await refreshSiteModuleEntries(queryClient, module.id);
          if (patch.properties) await queryClient.invalidateQueries({ queryKey: ["cms", "fixed-values", "siteModuleEntry"] });
          if (patch.seo) await queryClient.invalidateQueries({ queryKey: ["cms", "seo"] });
        } catch (error) {
          message ??= error instanceof Error ? t(error.message) : t("Failed to refresh entries");
        }
        if (patch.status && succeeded.length) {
          const changed = new Set(succeeded.map((item) => item.id));
          setSelected((current) => {
            const next = new Map(current);
            for (const [key, item] of current) {
              if (changed.has(item.id)) next.set(key, { ...item, status: patch.status! });
            }
            return next;
          });
        }
        const updated = succeeded.filter((item) => item.updated).length;
        const unchanged = succeeded.length - updated;
        if (updated) toast.success(t(updated === 1 ? msg("Updated 1 entry") : msg("Updated {count} entries"), { count: updated }));
        else if (!message && unchanged) toast.info(t("Selected entries already have these values"));
        if (message) toast.error(message);
      },
    });
    return result.cancelled ? { outcome: "cancelled" } : batchOutcome(result.succeeded);

    function batchOutcome(completed: readonly { id: string; updated: boolean }[]): OperationResult {
      if (!completed.length && !failedItemId) return { outcome: "cancelled" };
      const done = new Set(completed.map(({ id }) => id));
      const data = {
        total: items.length,
        completedCount: completed.length,
        remainingCount: items.length - completed.length,
        remainingEntryIds: items.filter(({ id }) => !done.has(id)).slice(0, 20).map(({ id }) => id),
        failedEntryId: failedItemId ?? null,
        failedEntrySavedStages: failedItemId ? writesByEntry.get(failedItemId) ?? [] : [],
        completed: completed.slice(0, 20),
      };
      if (failure) return { ...failure, outcome: writesByEntry.size ? "partial" : failure.outcome,
        data: { ...failure.data, ...data, failureOutcome: failure.outcome } };
      return { outcome: writesByEntry.size ? "saved" : "no_changes", data };
    }
  };

  return (
    <>
      <ModuleEntryBrowser
        key={module.id}
        siteId={module.siteId}
        moduleId={module.id}
        defaultStatus="all"
        emptyMessage={t("No entries")}
        showCreatedAt
        showSortOrderColumn={false}
        fallbackOrder={[
          { field: "sortOrder", direction: "desc" },
          { field: "createdAt", direction: "desc" },
        ]}
        routePrefix={module.routePrefix}
        defaultTemplateKey={module.defaultTemplateKey}
        templateNames={templateNames}
        enableRowReorder={canUpdate}
        disableRowReorder={
          reorder.isPending || editorOpen || pendingEntryId !== null || batchPending || batchOpen
        }
        createdEntryId={createdEntryId}
        parentListCreatedAt={module.listCreatedAt ?? "asc"}
        onParentFilterChange={setParentFilterId}
        onDataReorder={(entries, direction, movedId, scope) =>
          reorder.mutateAsync({ pageEntries: entries, moduleId: module.id, direction, movedId, scope })
        }
        enableRowSelection={canUpdate || canDelete}
        rowSelectionDisabled={batchPending || pendingEntryId !== null || reorder.isPending || batchOpen}
        multiple
        selected={selected}
        onSelectedChange={setSelected}
        extraColumns={actionColumn}
        toolbar={{
          leftActions: canCreate
            ? [
                {
                  key: "create-entry",
                  label: "Create entry",
                  icon: <Plus className="size-4" />,
                  variant: "default",
                  disabled: reorder.isPending || pendingEntryId !== null || batchPending || batchOpen,
                  onClick: () => { openCreate(); },
                },
              ]
            : [],
          selection: batchSelection(
            selected.size,
            [
              ...(selectedPages.length ? [{
                key: "warm-selected",
                label: msg("Warm up selected pages"),
                disabled: batchBusy,
                onClick: () => setWarmScope({ pages: selectedPages, batch: true }),
              }] : []),
              ...(canUpdate
                ? [
                    {
                      key: "batch-update",
                      label: "Batch update",
                      disabled: batchBusy,
                      onClick: () => { openBatchUpdate(); },
                    },
                    {
                      key: "enable-selected",
                      label: msg("Enable selected"),
                      disabled:
                        batchBusy ||
                        [...selected.values()].every((item) => item.status === "active"),
                      onClick: () => updateSelectedStatus("active"),
                    },
                    {
                      key: "disable-selected",
                      label: msg("Disable selected"),
                      disabled:
                        batchBusy ||
                        [...selected.values()].every((item) => item.status === "inactive"),
                      onClick: () => updateSelectedStatus("inactive"),
                    },
                  ]
                : []),
              ...(canDelete
                ? [
                    {
                      key: "delete-selected",
                      label: msg("Delete selected"),
                      variant: "destructive" as const,
                      disabled: batchBusy,
                      onClick: deleteSelected,
                    },
                  ]
                : []),
            ],
            () => setSelected(new Map()),
          ),
        }}
      />
      {warmScope && (
        <WarmSheet scope={warmScope}
          title={t(warmScope.batch ? msg("Warm up selected pages") : msg("Warm up"))}
          description={warmScope.batch ? t("{count} selected pages", { count: warmScope.pages.length }) : warmScope.pages[0].path}
          close={() => setWarmScope(undefined)} />
      )}
      {editorOpen ? (
        <SiteModuleEntrySheet
          open
          onOpenChange={(next) => {
            setEditorOpen(next);
            if (!next) setEntryProperties(false);
          }}
          onNeedProperties={() => setEntryProperties(true)}
          module={module}
          entry={editing}
          initialParentEntryId={parentFilterId}
          definitions={definitions}
          definitionsLoading={entryNeedsDefinitions && definitionsQuery.isPending}
          definitionsError={entryNeedsDefinitions && definitionsQuery.isError && definitionsQuery.data === undefined ? definitionsQuery.error : undefined}
          onRetryDefinitions={() => { void definitionsQuery.refetch(); }}
          modules={modules}
          templateField={templateField}
          onCreated={(next) => {
            if (!editing) setCreatedEntryId(next.id);
            setEditing((current) =>
              current && current.id === next.id && current.revision > next.revision ? current : next,
            );
          }}
        />
      ) : editorOpen ? (
        <DefinitionLoadingSheet open onOpenChange={setEditorOpen} title={editing ? "Edit entry" : "Create entry"} description="This entry belongs to {key}." descriptionValues={{ key: module.key }} query={definitionsQuery} />
      ) : null}
      {batchOpen && definitionsQuery.data ? (
        <SiteModuleEntryBatchSheet
          open
          onOpenChange={setBatchOpen}
          module={module}
          definitions={definitionsQuery.data}
          modules={modules}
          templateOptions={templateOptions}
          templateNames={templateNames}
          entries={batchTargets}
          onApply={applySelectedBatch}
        />
      ) : batchOpen ? (
        <DefinitionLoadingSheet open onOpenChange={setBatchOpen} title="Batch update" query={definitionsQuery} />
      ) : null}
    </>
  );
}

function DefinitionLoadingSheet({
  open,
  onOpenChange,
  title,
  description,
  descriptionValues,
  query,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  descriptionValues?: Readonly<Record<string, string>>;
  query: { isError: boolean; error: unknown };
}) {
  return (
    <PageSheet open={open} onOpenChange={onOpenChange} title={t(title)} description={description ? t(description, descriptionValues) : undefined}>
      <p className={query.isError ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
        {query.isError
          ? query.error instanceof Error ? t(query.error.message) : t("Failed to load the selected site module.")
          : t("Loading...")}
      </p>
    </PageSheet>
  );
}
