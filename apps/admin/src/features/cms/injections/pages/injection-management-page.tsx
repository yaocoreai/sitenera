import { useEffect, useMemo, useRef, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { HttpError } from "@admin/api/http/error";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageHeader } from "@admin/common/shell/page-header";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { useCmsSite } from "../../site/site-state";
import { createDocumentInjectionColumns } from "../components/document-injection-columns";
import { DocumentInjectionSheet } from "../components/document-injection-sheet";
import {
  DOCUMENT_INJECTION_PLACEMENTS,
  INJECTIONS_MENU_NODE_KEY,
  SITE_WIDE_SCOPE,
  consentPurposeLabels,
  consentPurposes,
  injectionStatuses,
  injectionsQueryKey,
  toErrorMessage,
  type DocumentInjection,
} from "../lib/injection";
import { cmsApi } from "@admin/api/modules/cms";
import { t, msg } from "@admin/common/i18n";

const filterSchema = z.object({
  keyword: z.string(),
  domainId: z.string(),
  placement: z.enum(["all", ...DOCUMENT_INJECTION_PLACEMENTS]),
  consent: z.enum(["all", "none", ...consentPurposes]),
  status: z.enum(["all", ...injectionStatuses]),
});
type Filters = z.infer<typeof filterSchema>;
const defaults: Filters = {
  keyword: "",
  domainId: "all",
  placement: "all",
  consent: "all",
  status: "all",
};

function listMayBeStale(error: unknown) {
  return error instanceof HttpError && (error.status === 404 || error.status === 409);
}

function listedInjections(queryClient: QueryClient, siteId: string) {
  const current = queryClient.getQueryData(injectionsQueryKey(siteId));
  return Array.isArray(current) ? (current as DocumentInjection[]) : undefined;
}

function reorderVisibleInjections(
  items: readonly DocumentInjection[],
  page: readonly DocumentInjection[],
  nextPage: readonly DocumentInjection[],
) {
  if (!page.length || page.length !== nextPage.length) return undefined;
  const start = items.findIndex((item) => item.id === page[0]?.id);
  if (start < 0) return undefined;
  const pageIds = new Set(page.map((item) => item.id));
  const slice = items.slice(start, start + page.length);
  if (slice.length !== page.length || slice.some((item) => !pageIds.has(item.id))) return undefined;
  const nextIds = new Set(nextPage.map((item) => item.id));
  if ([...pageIds].some((id) => !nextIds.has(id))) return undefined;
  const byId = new Map(items.map((item) => [item.id, item]));
  const next = items.slice();
  next.splice(
    start,
    page.length,
    ...nextPage.map((item) => byId.get(item.id) ?? item),
  );
  if (next.every((item, index) => item.id === items[index]?.id)) return undefined;
  return next.map((item, sortOrder) => ({ ...item, sortOrder }));
}

function patchListedInjections(
  queryClient: QueryClient,
  siteId: string,
  update: (items: DocumentInjection[]) => DocumentInjection[],
) {
  if (!siteId) return;
  queryClient.setQueryData(injectionsQueryKey(siteId), (current) =>
    Array.isArray(current) ? update(current) : current,
  );
}

export default function InjectionManagementPage() {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const {
    activeSiteId,
    activeSite: site,
    isLoading: sitesLoading,
    error: sitesError,
  } = useCmsSite();
  const [filters, setFilters] = useState(defaults);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [visibility, setVisibility] = useState<VisibilityState>({});
  const [order, setOrder] = useState<ColumnOrderState>([]);
  const {
    rowSelection,
    pending: batchPending,
    isLocked: batchLocked,
    reset: resetSelection,
    dropIds: dropSelectedIds,
    retain: retainSelection,
    tableSelection,
    selection: batchSelection,
    run: runBatch,
    guard: guardBatch,
  } = useAppDataBatch();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<DocumentInjection>();
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const [createVersion, setCreateVersion] = useState(0);
  useEffect(() => {
    setFilters(defaults);
    setPage(1);
    resetSelection();
    setSheetOpen(false);
    setEditing(undefined);
  }, [activeSiteId, resetSelection]);
  const injectionsQuery = useQuery({
    queryKey: injectionsQueryKey(activeSiteId),
    queryFn: () => cmsApi.injection.list({ siteId: activeSiteId }),
    enabled: Boolean(activeSiteId),
  });
  const injections = useMemo(
    () => injectionsQuery.data ?? [],
    [injectionsQuery.data],
  );
  const rows = useMemo(
    () =>
      injections.filter((item) => {
        const keyword = filters.keyword.trim().toLowerCase();
        if (filters.domainId === SITE_WIDE_SCOPE && item.domainId) return false;
        if (
          filters.domainId !== "all" &&
          filters.domainId !== SITE_WIDE_SCOPE &&
          item.domainId !== filters.domainId
        )
          return false;
        if (
          filters.placement !== "all" &&
          !(item.snippets ?? []).some(
            (snippet) => snippet.placement === filters.placement,
          )
        )
          return false;
        if (filters.consent === "none" && (item.requiredConsent ?? []).length)
          return false;
        if (
          filters.consent !== "all" &&
          filters.consent !== "none" &&
          !(item.requiredConsent ?? []).includes(filters.consent as DocumentInjection["requiredConsent"][number])
        )
          return false;
        if (filters.status !== "all" && item.status !== filters.status)
          return false;
        return (
          !keyword ||
          [
            item.remark ?? "",
            ...(item.snippets ?? []).map((snippet) => snippet.code),
            ...(item.subscriptions ?? []).map((subscription) => subscription.code),
          ].some((value) => value.toLowerCase().includes(keyword))
        );
      }),
    [filters, injections],
  );
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedRows = rows.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  );
  const tableRows = pagedRows;
  const filtersActive = Object.entries(filters).some(([key, value]) =>
    key === "keyword" ? Boolean(value.trim()) : value !== "all",
  );
  const nextSortOrder = injections.reduce((max, item) => Math.max(max, item.sortOrder), -1) + 1;
  const selectedInjections = useMemo(
    () => rows.filter((item) => rowSelection[item.id]),
    [rowSelection, rows],
  );
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);
  useEffect(() => {
    if (!injectionsQuery.data) return;
    retainSelection(new Set(injections.map((item) => item.id as string)));
  }, [injections, injectionsQuery.data, retainSelection]);
  const closeEditingIfRemoved = (ids: readonly string[]) => {
    const current = editingRef.current;
    if (!current || !ids.includes(current.id)) return;
    setSheetOpen(false);
    setEditing(undefined);
  };
  const toggleMutation = useMutation({
    mutationFn: async (item: DocumentInjection) => {
      const current = item.revision ? item : await cmsApi.injection.get({ injectionId: item.id });
      return cmsApi.injection.update({ injectionId: current.id,
        expectedRevision: current.revision,
        status: current.status === "active" ? "disabled" : "active",
      });
    },
    onSuccess: async (response, item) => {
      const siteId = item.siteId || activeSiteId;
      patchListedInjections(queryClient, siteId, (items) =>
        items.map((row) => (row.id === response.id ? response : row)),
      );
      if (editingRef.current?.id === item.id) setEditing(response);
      try {
        await queryClient.invalidateQueries({
          queryKey: injectionsQueryKey(siteId),
        });
      } catch {
        // The status change is already in the list. A failed refresh must not hide those rows.
      }
    },
    onError: (error) =>
      toast.error(toErrorMessage(error, msg("Failed to update injection"))),
  });
  const deleteMutation = useMutation({
    mutationFn: async (item: DocumentInjection) => {
      const current = item.revision ? item : await cmsApi.injection.get({ injectionId: item.id });
      return cmsApi.injection.delete({ injectionId: current.id, expectedRevision: current.revision });
    },
    onSuccess: async (_response, item) => {
      const siteId = item.siteId || activeSiteId;
      patchListedInjections(queryClient, siteId, (items) =>
        items.filter((row) => row.id !== item.id),
      );
      dropSelectedIds([item.id]);
      closeEditingIfRemoved([item.id]);
      toast.success(t("Document injection deleted"));
      try {
        await queryClient.invalidateQueries({
          queryKey: injectionsQueryKey(siteId),
        });
      } catch {
        // The row is already removed from the list. A failed refresh must not hide the other rows.
      }
    },
    onError: (error) =>
      toast.error(toErrorMessage(error, msg("Failed to delete injection"))),
  });
  const reorderMutation = useMutation({
    mutationFn: async (ordered: DocumentInjection[]) => {
      const saved: DocumentInjection[] = [];
      for (const item of ordered) {
        const current = await cmsApi.injection.get({ injectionId: item.id });
        if (current.sortOrder === item.sortOrder) {
          saved.push(current);
          continue;
        }
        saved.push(await cmsApi.injection.update({ injectionId: current.id,
          expectedRevision: current.revision,
          sortOrder: item.sortOrder,
        }));
      }
      return saved;
    },
    onSuccess: async (saved) => {
      const byId = new Map(saved.map((item) => [item.id, item]));
      patchListedInjections(queryClient, activeSiteId, (items) =>
        items.map((item) => byId.get(item.id) ?? item),
      );
      try {
        await queryClient.invalidateQueries({
          queryKey: injectionsQueryKey(activeSiteId),
        });
      } catch {
        // The new order is already in the list.
      }
    },
    onError: (error) => {
      toast.error(toErrorMessage(error, msg("Failed to reorder injections")));
      void queryClient.invalidateQueries({
        queryKey: injectionsQueryKey(activeSiteId),
      });
    },
  });
  const deleteSelected = () => {
    if (!selectedInjections.length || batchLocked() || toggleMutation.isPending)
      return;
    const targets = selectedInjections;
    const count = targets.length;
    const siteId = targets[0]?.siteId || activeSiteId;
    void runBatch({
      items: targets,
      confirm: () =>
        confirm({
          title: msg("Delete selected document injections?"),
          description: t("Delete {count} {entity}? This cannot be undone.", { count: count, entity: t(count === 1 ? "document injection" : "document injections") }),
          variant: "destructive",
        }),
      prepare: (items) => {
        const listed = listedInjections(queryClient, siteId);
        return items.flatMap((item) => {
          if (!listed) return [item];
          const latest = listed.find((row) => row.id === item.id);
          return latest ? [latest] : [];
        });
      },
      execute: async (item) => {
        const current = item.revision ? item : await cmsApi.injection.get({ injectionId: item.id });
        await cmsApi.injection.delete({ injectionId: current.id, expectedRevision: current.revision });
        return item.id as string;
      },
      onSettled: async (removedIds, failure) => {
        if (removedIds.length) {
          const removed = new Set(removedIds);
          patchListedInjections(queryClient, siteId, (items) =>
            items.filter((item) => !removed.has(item.id)),
          );
          dropSelectedIds(removedIds);
          closeEditingIfRemoved(removedIds);
          toast.success(
            t("Deleted {length} {entity}", {
              length: removedIds.length,
              entity: t(removedIds.length === 1 ? "document injection" : "document injections"),
            }),
          );
        }
        if (failure) {
          toast.error(
            toErrorMessage(
              failure.error,
              t("Failed to delete {target}", { target: failure.item.remark || t("this injection") }),
            ),
          );
        } else if (!removedIds.length) {
          toast.message(t("No document injections were deleted"));
        }
        if (
          (removedIds.length && !failure) ||
          listMayBeStale(failure?.error)
        ) {
          try {
            await queryClient.invalidateQueries({
              queryKey: injectionsQueryKey(siteId),
            });
          } catch {
            // Deleted rows are already removed from the list. A failed refresh must not hide the other rows.
          }
        }
      },
    });
  };
  const setStatusSelected = (status: (typeof injectionStatuses)[number]) => {
    const targets = selectedInjections.filter((item) => item.status !== status);
    if (!targets.length || batchLocked() || toggleMutation.isPending) return;
    const count = targets.length;
    const action = status === "active" ? "Enable" : "Disable";
    const siteId = targets[0]?.siteId || activeSiteId;
    void runBatch({
      items: targets,
      confirm: () =>
        confirm({
          title: t("{action} selected document injections?", { action: t(action) }),
          description: t(
            count === 1
              ? action === "Enable" ? msg("Enable 1 document injection?") : msg("Disable 1 document injection?")
              : action === "Enable" ? msg("Enable {count} document injections?") : msg("Disable {count} document injections?"),
            { count },
          ),
        }),
      prepare: (items) => {
        const listed = listedInjections(queryClient, siteId);
        return items.flatMap((item) => {
          if (!listed) return [item];
          const latest = listed.find((row) => row.id === item.id);
          return latest && latest.status !== status ? [latest] : [];
        });
      },
      execute: async (item) => {
        const current = item.revision ? item : await cmsApi.injection.get({ injectionId: item.id });
        return cmsApi.injection.update({ injectionId: current.id,
          expectedRevision: current.revision,
          status,
        });
      },
      onSettled: async (updated, failure) => {
        if (updated.length) {
          const byId = new Map(updated.map((item) => [item.id, item]));
          patchListedInjections(queryClient, siteId, (items) =>
            items.map((item) => byId.get(item.id) ?? item),
          );
          const fresh = updated.find((item) => item.id === editingRef.current?.id);
          if (fresh) setEditing(fresh);
          toast.success(t(
            updated.length === 1
              ? status === "active" ? msg("Enabled 1 document injection") : msg("Disabled 1 document injection")
              : status === "active" ? msg("Enabled {count} document injections") : msg("Disabled {count} document injections"),
            { count: updated.length },
          ));
        }
        if (failure) {
          toast.error(
            toErrorMessage(
              failure.error,
              t(action === "Enable" ? msg("Failed to enable {name}") : msg("Failed to disable {name}"), { name: failure.item.remark || t("this injection") }),
            ),
          );
        } else if (!updated.length) {
          toast.message(
            status === "active"
              ? t("No document injections were enabled")
              : t("No document injections were disabled"),
          );
        }
        if ((updated.length && !failure) || listMayBeStale(failure?.error)) {
          try {
            await queryClient.invalidateQueries({
              queryKey: injectionsQueryKey(siteId),
            });
          } catch {
            // Changed rows are already written into the list. A failed refresh must not hide them.
          }
        }
      },
    });
  };
  const pendingId = toggleMutation.isPending
    ? toggleMutation.variables?.id
    : deleteMutation.isPending
      ? deleteMutation.variables?.id
      : null;
  const columns = useMemo(
    () =>
      site
        ? createDocumentInjectionColumns({
            site,
            pendingId,
            selectionLocked: batchPending,
            onEdit: (item) => {
              if (batchLocked()) return;
              setEditing(item);
              setSheetOpen(true);
            },
            onToggle: (item) => {
              if (batchLocked() || toggleMutation.isPending) return;
              const action = item.status === "active" ? "Disable" : "Enable";
              void guardBatch(async () => {
                try {
                  if (
                    !(await confirm({
                      title: t("{action} document injection?", { action: t(action) }),
                      description: t(action === "Disable" ? msg("Disable {name}?") : msg("Enable {name}?"), { name: item.remark || t("this injection") }),
                    }))
                  )
                    return;
                  const siteId = item.siteId || activeSiteId;
                  const listed = listedInjections(queryClient, siteId);
                  const latest = listed?.find((row) => row.id === item.id);
                  if (listed && (!latest || latest.status !== item.status)) return;
                  await toggleMutation.mutateAsync(latest ?? item);
                } catch {
                  // The mutation reports its own error.
                }
              });
            },
            onDelete: (item) => {
              if (batchLocked() || toggleMutation.isPending) return;
              void guardBatch(async () => {
                try {
                  if (
                    !(await confirm({
                      title: msg("Delete document injection?"),
                      description: t("Delete {name}? This cannot be undone.", { name: item.remark || "this injection" }),
                      variant: "destructive",
                    }))
                  )
                    return;
                  const siteId = item.siteId || activeSiteId;
                  const listed = listedInjections(queryClient, siteId);
                  const latest = listed?.find((row) => row.id === item.id);
                  if (listed && !latest) return;
                  await deleteMutation.mutateAsync(latest ?? item);
                } catch {
                  // The mutation reports its own error.
                }
              });
            },
          })
        : [],
    [activeSiteId, batchLocked, batchPending, confirm, deleteMutation, guardBatch, pendingId, queryClient, site, toggleMutation],
  );
  const fields = useMemo<FormFieldSchema<Filters>[]>(
    () => [
      { name: "keyword", label: "Keywords", type: "input" },
      {
        name: "domainId",
        label: "Domain",
        type: "select",
        options: [
          { label: msg("All scopes"), value: "all" },
          { label: "Site-wide", value: SITE_WIDE_SCOPE },
          ...(site?.domains ?? []).map((domain) => ({
            label: domain.host,
            value: domain.id,
          })),
        ],
      },
      {
        name: "placement",
        label: msg("Placement"),
        type: "select",
        options: ["all", ...DOCUMENT_INJECTION_PLACEMENTS].map((value) => ({
          label: value === "all" ? msg("All placements") : value,
          value,
        })),
      },
      {
        name: "consent",
        label: "Consent",
        type: "select",
        options: [
          { label: msg("All consent"), value: "all" },
          { label: msg("No consent required"), value: "none" },
          ...consentPurposes.map((value) => ({
            label: consentPurposeLabels[value],
            value,
          })),
        ],
      },
      {
        name: "status",
        label: "Status",
        type: "select",
        options: [
          { label: msg("All statuses"), value: "all" },
          { label: "Active", value: "active" },
          { label: "Disabled", value: "disabled" },
        ],
      },
    ],
    [site?.domains],
  );
  return (
    <AccessPageGuard nodeKey={INJECTIONS_MENU_NODE_KEY}>
      <div className="flex min-w-0 flex-col gap-5">
        <PageHeader
          title={t("Document injections")}
          description={t("Trusted provider snippets, domain overrides, and consent gates.")}
        />
        <AppDataView<Filters, DocumentInjection>
          className="w-full min-w-0"
          filterForm={{
            urlQuery: false,
            schema: filterSchema,
            defaultValues: filters,
            fields,
            layout: {
              columns: { base: 1, md: 2 },
              maxWidth: "full",
            },
            onSubmit: async (values) => {
              if (batchLocked()) return;
              setFilters(values);
              resetSelection();
              setPage(1);
            },
            onReset: () => {
              if (batchLocked()) return;
              setFilters(defaults);
              resetSelection();
              setEditing(undefined);
              setSheetOpen(false);
              setPage(1);
            },
            disabled: batchPending,
          }}
          toolbar={{
            showFilterToggle: true,
            filterCount: filtersActive ? Object.entries(filters).filter(([key, value]) =>
              key === "keyword" ? Boolean(value.trim()) : value !== "all",
            ).length : 0,
            leftActions: site
              ? [
                  {
                    key: "create-injection",
                    label: msg("Create injection"),
                    icon: <Plus className="size-4" />,
                    variant: "default",
                    disabled: batchPending,
                    onClick: () => {
                      if (batchLocked()) return;
                      setEditing(undefined);
                      setCreateVersion((value) => value + 1);
                      setSheetOpen(true);
                    },
                  },
                ]
              : [],
            selection: batchSelection(selectedInjections.length, [
              {
                key: "enable-selected-injections",
                label: msg("Enable selected"),
                disabled: selectedInjections.every((item) => item.status === "active"),
                onClick: () => setStatusSelected("active"),
              },
              {
                key: "disable-selected-injections",
                label: msg("Disable selected"),
                disabled: selectedInjections.every((item) => item.status === "disabled"),
                onClick: () => setStatusSelected("disabled"),
              },
              {
                key: "delete-selected-injections",
                label: msg("Delete selected"),
                variant: "destructive",
                onClick: deleteSelected,
              },
            ]),
            right: (
              <AppDataViewOptions<DocumentInjection>
                columns={columns}
                columnVisibility={visibility}
                columnOrder={order}
                onColumnVisibilityChange={setVisibility}
                onColumnOrderChange={setOrder}
              />
            ),
          }}
          table={{
            data: tableRows,
            columns,
            getRowId: (item) => item.id,
            enableRowSelection: Boolean(site),
            ...tableSelection,
            emptyMessage: site ? msg("No document injections") : "Site could not be loaded",
            enableRowReorder: Boolean(site),
            disableRowReorder:
              filtersActive ||
              reorderMutation.isPending ||
              batchPending ||
              sheetOpen,
            onDataReorder: (nextPage) => {
              if (filtersActive || reorderMutation.isPending || sheetOpen) return;
              const ordered = reorderVisibleInjections(injections, tableRows, nextPage);
              if (!ordered) return;
              const previous = new Map(injections.map((item) => [item.id, item.sortOrder]));
              const changed = ordered.filter((item) => previous.get(item.id) !== item.sortOrder);
              patchListedInjections(queryClient, activeSiteId, () => ordered);
              if (changed.length) reorderMutation.mutate(changed);
            },
            isLoading: injectionsQuery.data === undefined && (sitesLoading || injectionsQuery.isLoading),
            // A failed refresh keeps the last rows. The table replaces any error with the empty error state, so only the initial load should take over the table.
            isError:
              (Boolean(sitesError) && !site) ||
              (injectionsQuery.isError && injectionsQuery.data === undefined),
            errorMessage: Boolean(sitesError) && !site
              ? "Failed to load site."
              : msg("Failed to load document injections."),
            columnVisibility: visibility,
            onColumnVisibilityChange: setVisibility,
            columnOrder: order,
            onColumnOrderChange: setOrder,
          }}
          pagination={{
            total: rows.length,
            selectedCount: selectedInjections.length,
            page: currentPage,
            totalPages,
            pageSize,
            pageSizeOptions: [10, 20, 50, 100],
            onPageChange: setPage,
            onPageSizeChange: (value) => {
              setPageSize(value);
              setPage(1);
            },
          }}
        />
      </div>
      {site ? (
        <DocumentInjectionSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          site={site}
          injection={editing}
          createVersion={createVersion}
          sortOrder={nextSortOrder}
          disabled={batchPending || reorderMutation.isPending}
        />
      ) : null}
    </AccessPageGuard>
  );
}
