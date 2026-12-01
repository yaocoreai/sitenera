import { canonicalPolicyPublishes, cmsCanonicalPolicies } from "../../contract/canonical-policy.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ColumnOrderState,
  RowSelectionState,
  VisibilityState,
} from "@tanstack/react-table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { HttpError } from "@admin/api/http/error";
import { AccessPageGuard, useAccess } from "@admin/common/access";
import { AppDataView, AppDataViewOptions, latestListedRows, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageHeader } from "@admin/common/shell/page-header";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { languageOptionsForCodes } from "@admin/common/utils/languages";
import { invalidateCmsSiteQueries } from "@admin/features/cms/site/site-state";
import { useCmsSite } from "../../site/site-state";
import { createDomainColumns } from "../components/domain-columns";
import { DomainSheet } from "../components/domain-edit-sheet";
import {
  DOMAIN_CREATE_ACTION,
  DOMAIN_DELETE_ACTION,
  DOMAIN_MENU_NODE_KEY,
  DOMAIN_UPDATE_ACTION,
  canDeleteManagedDomain,
  domainLocaleOptions,
  planDomainBatchDelete,
  independentDomainIds,
  isLastIndependentDomain,
  reorderDomainPage,
  sameDomainRecord,
  toErrorMessage,
  type DomainRow,
} from "../lib/domain";
import { cmsDomainApi } from "@admin/api/modules/cms-domain";
import type { CmsDomainIndexNowResult } from "@admin/api/modules/cms-domain";
import { t, msg } from "@admin/common/i18n";

function reportIndexNow(results: readonly CmsDomainIndexNowResult[]) {
  const hostsOf = (items: readonly CmsDomainIndexNowResult[]) => items
    .map((result) => result.host)
    .filter((host): host is string => Boolean(host))
    .join(", ");
  const accepted = results.reduce((count, result) => count + (result.outcome === "skipped" ? 0 : result.urlCount), 0);
  const limited = results.some((result) => result.reason === "rate_limit");
  const unavailable = results.filter((result) => result.reason === "unavailable");
  const rejected = results.filter((result) => result.reason === "rejected");
  if (accepted) toast.success(t("Submitted {count} URLs to IndexNow.", { count: accepted }));
  if (limited) toast.error(t("IndexNow asked to wait. Try again later. If today's pages have not changed, do not submit them again."));
  if (unavailable.length) toast.error(t("IndexNow could not be reached for {hosts}.", { hosts: hostsOf(unavailable) }));
  if (rejected.length) toast.error(t("IndexNow rejected {hosts}.", { hosts: hostsOf(rejected) }));
  if (!accepted && !limited && !unavailable.length && !rejected.length) toast.message(t("No URLs were submitted."));
}

const domainQuerySchema = z.object({
  keyword: z.string(),
  canonicalPolicy: z.enum(["all", ...cmsCanonicalPolicies]),
});
type DomainQueryValues = z.infer<typeof domainQuerySchema>;

const defaultFilters: DomainQueryValues = {
  keyword: "",
  canonicalPolicy: "all",
};
const pageSizeOptions = [10, 20, 50, 100];

export default function DomainManagementPage() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { canAccessAction } = useAccess();
  const {
    activeSiteId,
    activeSite: selectedSite,
    isLoading: sitesLoading,
    error: sitesError,
  } = useCmsSite();
  const canMutate = selectedSite?.lifecycleState === "operational";
  const canCreate = canAccessAction(DOMAIN_CREATE_ACTION).allowed && canMutate;
  const canUpdate = canAccessAction(DOMAIN_UPDATE_ACTION).allowed && canMutate;
  const canDelete = canAccessAction(DOMAIN_DELETE_ACTION).allowed && canMutate;
  const [filters, setFilters] = useState(defaultFilters);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(pageSizeOptions[0]);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const {
    rowSelection,
    setRowSelection,
    pending: batchPending,
    isLocked: batchLocked,
    reset: resetSelection,
    dropIds: dropSelectedIds,
    tableSelection,
    selection: batchSelection,
    run: runBatch,
    guard: guardBatch,
  } = useAppDataBatch();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetMode, setSheetMode] = useState<"create" | "edit">("create");
  const [editingDomain, setEditingDomain] = useState<DomainRow>();
  const editingDomainRef = useRef(editingDomain);
  editingDomainRef.current = editingDomain;
  const [createVersion, setCreateVersion] = useState(0);
  const [ignoredIndependentIds, setIgnoredIndependentIds] = useState<string[]>(
    [],
  );

  useEffect(() => {
    setPage(1);
    setSheetOpen(false);
    setEditingDomain(undefined);
    setIgnoredIndependentIds([]);
    resetSelection();
  }, [activeSiteId, resetSelection]);

  const supportedLocaleOptions = useMemo(
    () => domainLocaleOptions(
      languageOptionsForCodes(selectedSite?.supportedLocales ?? []),
      selectedSite?.supportedLocales ?? [],
    ),
    [selectedSite?.supportedLocales],
  );
  const queryFields = useMemo<FormFieldSchema<DomainQueryValues>[]>(
    () => [
      {
        name: "keyword",
        label: "Keywords",
        type: "input",
        placeholder: msg("Search host"),
      },
      {
        name: "canonicalPolicy",
        label: "Canonical policy",
        type: "select",
        options: [
          { label: msg("All policies"), value: "all" },
          { label: "Independent", value: "independent" },
          { label: "Alias", value: "alias" },
        ],
      },
    ],
    [],
  );
  const domainsQueryKey = ["cms", "domains", activeSiteId] as const;
  const domainsQuery = useQuery({
    queryKey: domainsQueryKey,
    queryFn: () => cmsDomainApi.list({ siteId: activeSiteId, page: 1, pageSize: 100 }),
    enabled: Boolean(activeSiteId),
  });
  const deleteMutation = useMutation({
    mutationFn: (domain: DomainRow) =>
      cmsDomainApi.delete({ domainId: domain.id, expectedRevision: domain.revision }),
    onSuccess: async (deleted) => {
      toast.success(t("Domain deleted"));
      if (editingDomainRef.current?.id === deleted.id) {
        setSheetOpen(false);
        setEditingDomain(undefined);
      }
      dropSelectedIds([deleted.id]);
      setIgnoredIndependentIds((ids) =>
        ids.includes(deleted.id) ? ids : [...ids, deleted.id],
      );
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["cms", "domains", activeSiteId],
        }),
        invalidateCmsSiteQueries(queryClient),
      ]);
    },
    onError: async (error) => {
      toast.error(toErrorMessage(error, msg("Failed to delete domain")));
      if (
        error instanceof HttpError &&
        (error.status === 404 || error.status === 409)
      ) {
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: ["cms", "domains", activeSiteId],
          }),
          invalidateCmsSiteQueries(queryClient),
        ]);
      }
    },
  });
  const indexNowMutation = useMutation({
    mutationFn: (domainIds: readonly string[]) => cmsDomainApi.indexNow({ domainIds }),
    onSuccess: (result) => reportIndexNow(result.results),
    onError: (error) => toast.error(toErrorMessage(error, msg("IndexNow submission failed"))),
  });
  const reorderMutation = useMutation({
    mutationFn: (ids: readonly string[]) => cmsDomainApi.reorder({ siteId: activeSiteId, ids }),
    onSuccess: async (saved) => {
      queryClient.setQueryData(domainsQueryKey, (current: { items: DomainRow[]; page: number; pageSize: number; total: number } | undefined) =>
        current ? { ...current, items: [...saved.items], total: saved.items.length } : current);
      toast.success(t("Domain order saved"));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["cms", "domains", activeSiteId] }),
        invalidateCmsSiteQueries(queryClient),
      ]);
    },
    onError: async (error) => {
      toast.error(toErrorMessage(error, msg("Failed to reorder domains")));
      await queryClient.invalidateQueries({ queryKey: ["cms", "domains", activeSiteId] });
    },
  });
  const allDomains = domainsQuery.data?.items ?? [];
  const filteredDomains = useMemo(() => {
    const keyword = filters.keyword.trim().toLowerCase();
    return allDomains.filter((domain) => {
      if (keyword && !domain.host.toLowerCase().includes(keyword)) return false;
      return filters.canonicalPolicy === "all" || domain.canonicalPolicy === filters.canonicalPolicy;
    });
  }, [allDomains, filters]);
  const rows = filteredDomains.slice((page - 1) * pageSize, page * pageSize);
  const total = filteredDomains.length;
  const loadedTotalPages = Math.max(1, Math.ceil(total / pageSize));
  const totalPages = domainsQuery.data ? loadedTotalPages : Math.max(loadedTotalPages, page);
  const pendingDomainId = deleteMutation.isPending
    ? deleteMutation.variables?.id
    : indexNowMutation.isPending && indexNowMutation.variables?.length === 1
      ? indexNowMutation.variables[0]
      : null;
  const independentIds = useMemo(
    () =>
      independentDomainIds(
        [...(selectedSite?.domains ?? []), ...rows],
        [
          ...ignoredIndependentIds,
          ...(pendingDomainId ? [pendingDomainId] : []),
        ],
      ),
    [ignoredIndependentIds, pendingDomainId, rows, selectedSite?.domains],
  );
  const selectedDomains = useMemo(
    () =>
      rows.filter(
        (domain) =>
          rowSelection[domain.id] &&
          canDeleteManagedDomain(domain, { allowed: canDelete, independentIds }),
      ),
    [canDelete, independentIds, rowSelection, rows],
  );
  const indexNowSelection = useMemo(
    () => selectedDomains.filter((domain) => canonicalPolicyPublishes(domain.canonicalPolicy)),
    [selectedDomains],
  );
  const submitIndexNow = (domains: readonly DomainRow[]) => {
    const targets = domains.filter((domain) => canonicalPolicyPublishes(domain.canonicalPolicy));
    if (!targets.length || !canUpdate || batchLocked() || indexNowMutation.isPending) return;
    const host = targets[0]?.host ?? "";
    void guardBatch(async () => {
      if (!(await confirm({
        title: targets.length === 1 ? msg("Submit to IndexNow?") : msg("Submit selected domains to IndexNow?"),
        description: targets.length === 1
          ? t("Notify IndexNow that the public pages on {host} have changed. IndexNow then fetches this domain's key file.", { host })
          : t("Notify IndexNow that the public pages on the selected independent domains have changed. Alias domains are skipped. IndexNow fetches each domain's key file."),
      }))) return;
      try {
        await indexNowMutation.mutateAsync(targets.map((domain) => domain.id));
      } catch {
        // The mutation reports its own error.
      }
    });
  };
  const deleteSelected = () => {
    if (!selectedDomains.length || !canDelete || batchLocked() || deleteMutation.isPending) return;
    const { targets, kept } = planDomainBatchDelete(selectedDomains, independentIds);
    if (!targets.length) {
      toast.error(t("The last independent domain cannot be deleted"));
      return;
    }
    const count = targets.length;
    const keptNote = kept
      ? t(" {host} stays because a site must keep one independent domain.", { host: kept.host })
      : "";
    const siteId = activeSiteId;
    const queryKey = domainsQueryKey;
    void runBatch({
      items: targets,
      confirm: () =>
        confirm({
          title: msg("Delete selected domains?"),
          description: t("Delete {count} {entity}?{keptNote}", { count: count, entity: count === 1 ? t("Domain") : t("Domains"), keptNote: keptNote }),
          variant: "destructive",
        }),
      prepare: (domains) => latestListedRows(
        queryClient.getQueryData<{ items?: typeof domains }>(queryKey)?.items,
        domains,
      ),
      execute: async (domain) => {
        await cmsDomainApi.delete({ domainId: domain.id, expectedRevision: domain.revision });
        return domain.id;
      },
      onSettled: async (removedIds, failure) => {
        if (removedIds.length) {
          dropSelectedIds(removedIds);
          setIgnoredIndependentIds((ids) => [...new Set([...ids, ...removedIds])]);
          if (editingDomainRef.current && removedIds.includes(editingDomainRef.current.id)) {
            setSheetOpen(false);
            setEditingDomain(undefined);
          }
          toast.success(
            kept
              ? t("Deleted {length} {entity}. {host} was kept.", { length: removedIds.length, entity: removedIds.length === 1 ? t("Domain") : t("Domains"), host: kept.host })
              : t("Deleted {length} {entity}", { length: removedIds.length, entity: removedIds.length === 1 ? t("Domain") : t("Domains") }),
          );
        }
        if (failure) toast.error(toErrorMessage(failure.error, t("Failed to delete {target}", { target: failure.item.host })));
        else if (!removedIds.length) toast.message(t("No domains were deleted"));
        try {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["cms", "domains", siteId] }),
            invalidateCmsSiteQueries(queryClient),
          ]);
        } catch {
          // Deleted domains are already removed from the selection.
        }
      },
    });
  };
  useEffect(() => {
    setRowSelection((current) => {
      let changed = false;
      const next: RowSelectionState = {};
      for (const [id, selected] of Object.entries(current)) {
        if (!selected) {
          changed = true;
          continue;
        }
        const domain = rows.find((item) => item.id === id);
        if (
          !domain ||
          !canDeleteManagedDomain(domain, {
            allowed: canDelete,
            independentIds,
          })
        ) {
          changed = true;
          continue;
        }
        next[id] = true;
      }
      return changed ? next : current;
    });
  }, [canDelete, independentIds, rows]);
  useEffect(() => {
    if (domainsQuery.isSuccess && page > totalPages) setPage(totalPages);
  }, [domainsQuery.isSuccess, page, totalPages]);
  useEffect(() => {
    if (!editingDomain) return;
    const candidates: DomainRow[] = [];
    const listed = rows.find((domain) => domain.id === editingDomain.id);
    if (listed) candidates.push(listed);
    const fromSite = selectedSite?.domains.find(
      (domain) => domain.id === editingDomain.id,
    );
    if (fromSite) {
      candidates.push({
        ...editingDomain,
        ...fromSite,
        siteId: editingDomain.siteId,
      });
    }
    const fresh = candidates.reduce(
      (best, item) => (item.revision > best.revision ? item : best),
      editingDomain,
    );
    if (sameDomainRecord(editingDomain, fresh)) return;
    setEditingDomain(fresh);
  }, [editingDomain, rows, selectedSite?.domains]);
  const activeFilterCount = [
    filters.keyword.trim(),
    filters.canonicalPolicy !== "all" ? filters.canonicalPolicy : "",
  ].filter(Boolean).length;
  const columns = useMemo(
    () =>
      createDomainColumns({
        canUpdate,
        canDeleteDomain: (domain) =>
          canDeleteManagedDomain(domain, {
            allowed: canDelete,
            independentIds,
          }),
        pendingDomainId,
        selectionLocked: batchPending,
        localeOptions: supportedLocaleOptions,
        onEdit: (domain) => {
          if (batchLocked()) return;
          setSheetMode("edit");
          setEditingDomain(domain);
          setSheetOpen(true);
        },
        onDelete: (domain) => {
          if (batchLocked() || deleteMutation.isPending) return;
          if (
            !canDeleteManagedDomain(domain, {
              allowed: canDelete,
              independentIds,
            })
          )
            return;
          void guardBatch(async () => {
            try {
              if (
                await confirm({
                  title: msg("Delete domain?"),
                  description: t("Delete {host}?", { host: domain.host }),
                  variant: "destructive",
                })
              ) {
                const [latest] = latestListedRows(
                  queryClient.getQueryData<{ items?: typeof rows }>(domainsQueryKey)?.items,
                  [domain],
                );
                if (!latest) {
                  dropSelectedIds([domain.id]);
                  return;
                }
                await deleteMutation.mutateAsync(latest);
              }
            } catch {
              // The mutation reports its own error.
            }
          });
        },
        onIndexNow: (domain) => submitIndexNow([domain]),
      }),
    [
      batchLocked,
      batchPending,
      canDelete,
      canUpdate,
      confirm,
      deleteMutation,
      domainsQueryKey,
      dropSelectedIds,
      guardBatch,
      independentIds,
      indexNowMutation,
      pendingDomainId,
      queryClient,
      rows,
      submitIndexNow,
      supportedLocaleOptions,
    ],
  );

  return (
    <AccessPageGuard nodeKey={DOMAIN_MENU_NODE_KEY}>
      <div className="flex flex-col gap-5">
        <PageHeader
          title={t("Domain management")}
          description={t("Hosts, locale defaults, and alias redirects for this site. Drag to reorder an unfiltered list.")}
        />
        <AppDataView<DomainQueryValues, DomainRow>
          filterForm={{
            schema: domainQuerySchema,
            defaultValues: filters,
            fields: queryFields,
            layout: { columns: { base: 1, md: 2 }, maxWidth: "full" },
            disabled: batchPending,
            onSubmit: async (values) => {
              if (batchLocked()) return;
              setFilters(values);
              resetSelection();
              setPage(1);
            },
            onReset: () => {
              if (batchLocked()) return;
              setFilters(defaultFilters);
              resetSelection();
              setPage(1);
            },
          }}
          toolbar={{
            showFilterToggle: true,
            filterCount: activeFilterCount,
            leftActions:
              canCreate && selectedSite
                ? [
                    {
                      key: "create-domain",
                      label: "Create domain",
                      icon: <Plus className="size-4" />,
                      variant: "default",
                      disabled: batchPending,
                      onClick: () => {
                        if (batchLocked()) return;
                        setSheetMode("create");
                        setEditingDomain(undefined);
                        setCreateVersion((value) => value + 1);
                        setSheetOpen(true);
                      },
                    },
                  ]
                : [],
            selection: canDelete
              ? batchSelection(selectedDomains.length, [
                  ...(canUpdate && indexNowSelection.length
                    ? [{
                        key: "indexnow-selected-domains",
                        label: "Submit to IndexNow",
                        variant: "outline" as const,
                        onClick: () => submitIndexNow(indexNowSelection),
                      }]
                    : []),
                  {
                    key: "delete-selected-domains",
                    label: msg("Delete selected"),
                    variant: "destructive",
                    onClick: deleteSelected,
                  },
                ])
              : undefined,
            right: (
              <AppDataViewOptions<DomainRow>
                columns={columns}
                columnVisibility={columnVisibility}
                columnOrder={columnOrder}
                onColumnVisibilityChange={setColumnVisibility}
                onColumnOrderChange={setColumnOrder}
              />
            ),
          }}
          table={{
            data: rows,
            columns,
            getRowId: (domain) => domain.id,
            enableRowSelection: canDelete
              ? (domain) =>
                  canDeleteManagedDomain(domain, {
                    allowed: true,
                    independentIds,
                  })
              : false,
            ...tableSelection,
            emptyMessage: activeSiteId ? msg("No domains") : "Site could not be loaded",
            isLoading: domainsQuery.data === undefined && (sitesLoading || domainsQuery.isLoading),
            isError: (Boolean(sitesError) && !selectedSite) || (domainsQuery.isError && domainsQuery.data === undefined),
            errorMessage: toErrorMessage(
              domainsQuery.error ?? sitesError,
              msg("Failed to load domains. Try again later."),
            ),
            columnVisibility,
            onColumnVisibilityChange: setColumnVisibility,
            columnOrder,
            onColumnOrderChange: setColumnOrder,
            enableRowReorder: canUpdate,
            disableRowReorder: activeFilterCount > 0 || reorderMutation.isPending || batchPending || sheetOpen,
            onDataReorder: (nextPage) => {
              if (activeFilterCount > 0 || reorderMutation.isPending || batchPending || sheetOpen) return;
              const ordered = reorderDomainPage(allDomains, rows, nextPage);
              if (!ordered) return;
              queryClient.setQueryData(domainsQueryKey, (current: { items: DomainRow[]; page: number; pageSize: number; total: number } | undefined) =>
                current ? { ...current, items: ordered } : current);
              reorderMutation.mutate(ordered.map((domain) => domain.id));
            },
          }}
          pagination={{
            total,
            selectedCount: selectedDomains.length,
            page,
            totalPages,
            pageSize,
            pageSizeOptions,
            isLocked: batchLocked,
            onPageChange: (value) => {
              if (value === page) return;
              setPage(value);
              resetSelection();
            },
            onPageSizeChange: (value) => {
              if (value === pageSize) return;
              setPageSize(value);
              setPage(1);
              resetSelection();
            },
          }}
        />
      </div>
      {selectedSite ? (
        <DomainSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          mode={sheetMode}
          site={selectedSite}
          domain={editingDomain}
          domains={allDomains}
          createVersion={createVersion}
          localeOptions={supportedLocaleOptions}
          lockIndependent={
            editingDomain
              ? isLastIndependentDomain(editingDomain, independentIds)
              : false
          }
          onMissing={() => {
            setSheetOpen(false);
            setEditingDomain(undefined);
          }}
          onSaved={(domain) => {
            setIgnoredIndependentIds((ids) => {
              if (canonicalPolicyPublishes(domain.canonicalPolicy))
                return ids.filter((id) => id !== domain.id);
              return ids.includes(domain.id) ? ids : [...ids, domain.id];
            });
          }}
        />
      ) : null}
    </AccessPageGuard>
  );
}
