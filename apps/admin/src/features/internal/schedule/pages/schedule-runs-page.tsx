import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ColumnOrderState, RowSelectionState, VisibilityState } from "@tanstack/react-table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { useSearchParams } from "react-router";

import {
  scheduleApi,
  scheduleReplayableStatuses,
  type ScheduleReplayableStatus,
  type ScheduleReplayResult,
  type ScheduleRun,
} from "@admin/api/modules/schedule";
import { AppDataView, AppDataViewOptions, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { RecordDetailsAgent, useRecordListDetails } from "@admin/common/agent/record-details";
import { filteredStatusReport, reportQueryStatus, useReportAgent } from "@admin/common/report";
import { PageHeader } from "@admin/common/shell/page-header";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Button } from "@admin/common/ui/button";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { Spinner } from "@admin/common/ui/spinner";
import { JsonBlock } from "../components/json-block";
import { ScheduleStatus, scheduleStatusLabel } from "../components/schedule-status";
import { t, msg } from "@admin/common/i18n";

const statuses = [
  "all",
  "running",
  "completed",
  "failed",
  "consume_failed",
  "unknown_outcome",
] as const;
const reportStatuses = statuses.slice(1).map((key) => ({ key, label: scheduleStatusLabel(key) }));
const filterSchema = z.object({
  scheduleKey: z.string(),
  status: z.enum(statuses),
});
type FilterValues = z.infer<typeof filterSchema>;
const filterFields: FormFieldSchema<FilterValues>[] = [
  {
    name: "scheduleKey",
    label: msg("Schedule key"),
    type: "input",
    placeholder: msg("All schedules"),
  },
  {
    name: "status",
    label: "Status",
    type: "select",
    options: statuses.map((value) => ({ label: scheduleStatusLabel(value), value })),
  },
];

function canReplay(status: string): status is ScheduleReplayableStatus {
  return scheduleReplayableStatuses.includes(status as ScheduleReplayableStatus);
}

function writeParam(params: URLSearchParams, key: string, value: string) {
  if (value) params.set(key, value);
  else params.delete(key);
}

function replayMessage(result: ScheduleReplayResult) {
  const parts = [t("{count} replayed", { count: result.replayed })];
  if (result.failed) parts.push(t("{count} failed", { count: result.failed }));
  if (result.skipped) parts.push(t("{count} skipped", { count: result.skipped }));
  if (result.remaining) parts.push(t("{count} remaining", { count: result.remaining }));
  return parts.join(", ");
}

const selectedReplayLimit = 20;

export default function ScheduleRunsPage({ headerActions }: { headerActions: ReactNode }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const confirm = useConfirm();
  const client = useQueryClient();
  const scheduleKey = searchParams.get("scheduleKey")?.trim() ?? "";
  const statusValue = searchParams.get("status");
  const status = statuses.find((item) => item === statusValue) ?? "all";
  useEffect(() => {
    const raw = searchParams.get("scheduleKey");
    const updated = new URLSearchParams(searchParams);
    let changed = false;
    if (raw !== null && raw.trim() !== raw) {
      if (raw.trim()) updated.set("scheduleKey", raw.trim());
      else updated.delete("scheduleKey");
      changed = true;
    }
    if (statusValue && !statuses.some((item) => item === statusValue)) {
      updated.delete("status");
      changed = true;
    }
    if (changed) setSearchParams(updated, { replace: true });
  }, [searchParams, setSearchParams, statusValue]);
  const [pageSize, setPageSize] = useState(50);
  const [selectedId, setSelectedId] = useState<string>();
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const {
    rowSelection,
    setRowSelection,
    pending: batchPending,
    isLocked: batchLocked,
    reset: resetSelection,
    tableSelection,
    selection: batchSelection,
    guard: guardBatch,
  } = useAppDataBatch();
  const [cursors, setCursors] = useState<string[]>([]);
  const filterKey = `${scheduleKey}\n${status}`;
  const [seenFilter, setSeenFilter] = useState(filterKey);
  const filtersChanged = seenFilter !== filterKey;
  if (filtersChanged) {
    setSeenFilter(filterKey);
    setCursors([]);
    resetSelection();
  }
  const activeCursors = filtersChanged ? [] : cursors;
  const cursor = activeCursors.at(-1);
  const selection = filtersChanged ? {} : rowSelection;
  const appliedFilters = {
    ...(scheduleKey ? { scheduleKey } : {}),
    ...(status === "all" ? {} : { status }),
  };
  const runs = useQuery({
    queryKey: ["internal", "schedule", "runs", scheduleKey, status, cursor, pageSize],
    queryFn: () =>
      scheduleApi.listRuns({
        limit: pageSize,
        ...(cursor ? { cursor } : {}),
        ...appliedFilters,
      }),
  });
  useReportAgent(filteredStatusReport({
    id: "schedule-runs", title: "Schedule runs", filters: appliedFilters, states: reportStatuses,
    counts: runs.data?.stats, status: reportQueryStatus(runs), refreshing: runs.isFetching,
  }));
  useRecordListDetails("schedule-run", runs.data?.items ?? [], setSelectedId);
  useEffect(() => {
    const items = runs.data?.items;
    if (!items) return;
    const replayable = new Set(items.filter((run) => canReplay(run.status)).map((run) => run.id));
    setRowSelection((current) => {
      let changed = false;
      const next: RowSelectionState = {};
      for (const [id, selected] of Object.entries(current)) {
        if (selected && replayable.has(id)) next[id] = true;
        else changed = true;
      }
      return changed ? next : current;
    });
  }, [runs.data]);
  const detail = useQuery({
    queryKey: ["internal", "schedule", "run", selectedId],
    enabled: Boolean(selectedId),
    queryFn: () => scheduleApi.readRun(selectedId!),
  });
  const replay = useMutation({
    mutationFn: (input: {
      runId?: string;
      runIds?: string[];
      scheduleKey?: string;
      statuses?: readonly ScheduleReplayableStatus[];
    }) =>
      scheduleApi.replay({
        statuses: input.statuses ? [...input.statuses] : [...scheduleReplayableStatuses],
        ...(input.runId ? { runId: input.runId } : {}),
        ...(input.runIds ? { runIds: input.runIds } : {}),
        ...(input.scheduleKey ? { scheduleKey: input.scheduleKey } : {}),
      }),
    onSuccess: async (result) => {
      const message = replayMessage(result);
      if (result.failed > 0 || (result.replayed === 0 && result.skipped > 0)) toast.error(message);
      else toast.success(message);
      await client.invalidateQueries({ queryKey: ["internal", "schedule"] });
    },
    onError: async (error) => {
      toast.error(error instanceof Error ? t(error.message) : t("Replay failed"));
      await client.invalidateQueries({ queryKey: ["internal", "schedule"] });
    },
  });
  const columns = useMemo<AppTableColumnDef<ScheduleRun>[]>(
    () => [
      {
        accessorKey: "scheduleKey",
        size: 420,
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Schedule")} />,
        meta: { label: "Schedule", className: "break-all" },
        cell: ({ row }) => (
          <span className="block font-mono text-xs">{row.original.scheduleKey}</span>
        ),
      },
      {
        accessorKey: "status",
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Status")} />,
        meta: { label: "Status" },
        cell: ({ row }) => <ScheduleStatus value={row.original.status} />,
      },
      {
        accessorKey: "triggerSource",
        header: msg("Trigger"),
        meta: { label: msg("Trigger") },
      },
      {
        accessorKey: "scheduledAt",
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Scheduled")} />,
        meta: { label: "Scheduled" },
        size: 220,
      },
      {
        accessorKey: "attemptCount",
        header: "Attempts",
        meta: { label: "Attempts" },
        cell: ({ row }) => `${row.original.attemptCount}/${row.original.maxAttempts}`,
      },
      {
        accessorKey: "updatedAt",
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Updated")} />,
        meta: { label: "Updated" },
        size: 220,
      },
      {
        id: "actions",
        header: "Actions",
        enableHiding: false,
        meta: { label: "Actions", pin: "right" },
        cell: ({ row }) => (
          <Button
            size="xs"
            variant="outline"
            onClick={() => setSelectedId(row.original.id)}
          >
            {t("View")}</Button>
        ),
      },
    ],
    [],
  );
  const filters = { scheduleKey, status } satisfies FilterValues;
  const replayStatuses = canReplay(status) ? [status] : [...scheduleReplayableStatuses];
  const retryScope = [
    scheduleKey ? `schedule ${scheduleKey}` : "",
    canReplay(status) ? `status ${status}` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  const selectedReplayable = (runs.data?.items ?? []).filter(
    (run) => selection[run.id] && canReplay(run.status),
  );
  const applyFilters = (values: FilterValues) => {
    if (batchLocked()) return;
    const updated = new URLSearchParams(searchParams);
    updated.set("view", "runs");
    writeParam(updated, "scheduleKey", values.scheduleKey.trim());
    if (values.status === "all") updated.delete("status");
    else updated.set("status", values.status);
    setSearchParams(updated, { replace: true });
  };
  const selectedRun = detail.data?.run;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("Schedule runs")}
        description={t("Persisted runs. Retry failed ones, up to 20 per request.")}
      >
        {headerActions}
      </PageHeader>
      <AppDataView<FilterValues, ScheduleRun>
        filterForm={{
          urlQuery: false,
          schema: filterSchema,
          defaultValues: filters,
          fields: filterFields,
          layout: { columns: { base: 1, md: 2 }, maxWidth: "full" },
          disabled: batchPending,
          onSubmit: async (values) => applyFilters(values),
          onReset: () => applyFilters({ scheduleKey: "", status: "all" }),
        }}
        toolbar={{
          showFilterToggle: true,
          filterCount: [scheduleKey, status === "all" ? "" : status].filter(Boolean).length,
          leftActions: [
            {
              key: "retry-failed",
              label: retryScope ? t("Retry failed in {retryScope}", { retryScope: retryScope }) : t("Retry failed"),
              variant: "default",
              disabled: batchPending || replay.isPending,
              onClick: () => {
                if (batchLocked() || replay.isPending) return;
                void guardBatch(async () => {
                  if (
                    !(await confirm({
                      title: msg("Retry failed schedule runs?"),
                      description: retryScope
                        ? t("Failed runs in {retryScope} execute again for the same scheduled time. At most 20 run in this request.", { retryScope: retryScope })
                        : msg("Failed runs execute again for the same scheduled time. At most 20 run in this request."),
                      confirmText: msg("Retry failed runs"),
                    }))
                  )
                    return;
                  try {
                    await replay.mutateAsync({
                      statuses: replayStatuses,
                      ...(scheduleKey ? { scheduleKey } : {}),
                    });
                  } catch {
                    // The mutation reports its own error.
                  }
                });
              },
            },
          ],
          selection: batchSelection(selectedReplayable.length, [
            {
              key: "retry-selected",
              label:
                selectedReplayable.length > selectedReplayLimit
                  ? t("Retry {selectedReplayLimit} newest of {length} selected", { selectedReplayLimit: selectedReplayLimit, length: selectedReplayable.length })
                  : t("Retry selected ({length})", { length: selectedReplayable.length }),
              icon: <RotateCcw className="size-4" />,
              variant: "default",
              disabled: replay.isPending,
              onClick: () => {
                if (batchLocked() || replay.isPending) return;
                const batch = [...selectedReplayable]
                  .sort((left, right) => {
                    if (left.createdAt !== right.createdAt) {
                      return left.createdAt < right.createdAt ? 1 : -1;
                    }
                    return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
                  })
                  .slice(0, selectedReplayLimit);
                const leftOut = selectedReplayable.length - batch.length;
                void guardBatch(async () => {
                  if (
                    !(await confirm({
                      title: t("Retry {length} selected schedule runs?", { length: batch.length }),
                      description:
                        leftOut > 0
                          ? (leftOut === 1 ? t("The {length} newest selected runs execute one after another for their scheduled time. 1 selected run stays selected.", { length: batch.length }) : t("The {length} newest selected runs execute one after another for their scheduled time. {leftOut} selected runs stay selected.", { length: batch.length, leftOut: leftOut }))
                          : msg("These runs execute one after another for their scheduled time."),
                      confirmText: msg("Retry selected"),
                    }))
                  )
                    return;
                  try {
                    await replay.mutateAsync({ runIds: batch.map((run) => run.id) });
                  } catch {
                    // The mutation reports its own error.
                  }
                });
              },
            },
          ]),
          right: (
            <AppDataViewOptions<ScheduleRun>
              columns={columns}
              columnVisibility={columnVisibility}
              columnOrder={columnOrder}
              onColumnVisibilityChange={setColumnVisibility}
              onColumnOrderChange={setColumnOrder}
            />
          ),
        }}
        table={{
          data: [...(runs.data?.items ?? [])],
          columns,
          getRowId: (run) => run.id,
          isLoading: runs.isLoading,
          isError: runs.isError && runs.data === undefined,
          errorMessage:
            runs.error instanceof Error ? runs.error.message : msg("Failed to load schedule runs."),
          emptyMessage: msg("No schedule runs match the filters."),
          columnVisibility,
          onColumnVisibilityChange: setColumnVisibility,
          columnOrder,
          onColumnOrderChange: setColumnOrder,
          enableRowSelection: (run) => canReplay(run.status),
          ...tableSelection,
          rowSelection: selection,
        }}
        cursorPagination={{
          total: runs.data?.stats.total,
          page: activeCursors.length + 1,
          pageSize,
          pageSizeOptions: [10, 20, 50, 100],
          hasNext: Boolean(runs.data?.nextCursor),
          disabled: runs.isFetching || batchPending,
          isLocked: batchLocked,
          onPrevious: () => {
            const expectedLast = activeCursors.at(-1);
            setCursors((current) =>
              current.at(-1) === expectedLast ? current.slice(0, -1) : current,
            );
            resetSelection();
          },
          onNext: () => {
            const next = runs.data?.nextCursor;
            if (!next) return;
            setCursors((current) => (current.at(-1) === next ? current : [...current, next]));
            resetSelection();
          },
          onPageSizeChange: (next) => {
            setPageSize(next);
            setCursors([]);
            resetSelection();
          },
        }}
      />
      <PageSheet
        open={Boolean(selectedId)}
        onOpenChange={(open) => {
          if (!open) setSelectedId(undefined);
        }}
        agentLabel="Run details"
        title={t("Run details")}
        description={detail.data?.run.scheduleKey}
        size="editor"
        bodyClassName="px-4 pb-4"
      >
        {selectedId && (
          <RecordDetailsAgent
            recordType="schedule-run"
            recordId={selectedId}
            source={detail.data}
            status={reportQueryStatus({ ...detail, data: selectedRun?.id === selectedId ? detail.data : undefined })}
            refreshing={detail.isFetching}
            record={selectedRun && {
              scheduleKey: selectedRun.scheduleKey, scheduledAt: selectedRun.scheduledAt, triggerSource: selectedRun.triggerSource,
              status: selectedRun.status, attemptCount: selectedRun.attemptCount, maxAttempts: selectedRun.maxAttempts,
              leaseUntil: selectedRun.leaseUntil, completedAt: selectedRun.completedAt, updatedAt: selectedRun.updatedAt,
              hasError: Boolean(selectedRun.errorMessage),
            }}
          />
        )}
        {detail.isError && !detail.data ? (
          <p className="text-sm text-destructive">
            {detail.error instanceof Error ? t(detail.error.message) : t("Schedule run unavailable")}
          </p>
        ) : detail.data ? (
          <div className="grid gap-4">
            <div className="flex items-center gap-3">
              <h3 className="font-medium">{t("Detail")}</h3>
              <ScheduleStatus value={detail.data.run.status} />
              {canReplay(detail.data.run.status) ? (
                <Button
                  className="ml-auto"
                  size="sm"
                  variant="outline"
                  disabled={batchPending || replay.isPending}
                  onClick={() => {
                    const run = detail.data?.run;
                    if (!run || batchLocked() || replay.isPending) return;
                    void guardBatch(async () => {
                      if (
                        !(await confirm({
                          title: msg("Replay this schedule run?"),
                          description: msg("This run executes again for the same scheduled time."),
                          confirmText: msg("Replay run"),
                        }))
                      )
                        return;
                      try {
                        await replay.mutateAsync({ runId: run.id });
                      } catch {
                        // The mutation reports its own error.
                      }
                    });
                  }}
                >
                  <RotateCcw />
                  {t("Replay")}</Button>
              ) : null}
            </div>
            <JsonBlock value={detail.data.run} />
          </div>
        ) : (
          <Spinner />
        )}
      </PageSheet>
    </div>
  );
}
