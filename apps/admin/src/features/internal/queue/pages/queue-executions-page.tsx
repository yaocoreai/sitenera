import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { useSearchParams } from "react-router";

import {
  queueApi,
  queueCancellableStatuses,
  queueReplayableStatuses,
  type QueueCancellableStatus,
  type QueueJob,
  type QueueReplayableStatus,
} from "@admin/api/modules/queue";
import { AppDataView, AppDataViewOptions, useAppDataBatch } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { RecordDetailsAgent, useRecordListDetails } from "@admin/common/agent/record-details";
import { filteredStatusReport, reportQueryStatus, useReportAgent } from "@admin/common/report";
import { PageHeader } from "@admin/common/shell/page-header";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Button } from "@admin/common/ui/button";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { Spinner } from "@admin/common/ui/spinner";
import { JsonBlock } from "../components/json-block";
import { QueueStatus, queueStatusLabel } from "../components/queue-status";
import { t, msg } from "@admin/common/i18n";

const statuses = [
  "all",
  "recorded",
  "dispatching",
  "dispatched",
  "dispatch_failed",
  "running",
  "completed",
  "consume_failed",
  "dead_letter",
  "unknown_outcome",
  "cancelled",
  "expired",
] as const;
const reportStatuses = statuses.slice(1).map((key) => ({ key, label: queueStatusLabel(key) }));
const filterSchema = z.object({
  queueKey: z.string(),
  jobKey: z.string(),
  status: z.enum(statuses),
});
type FilterValues = z.infer<typeof filterSchema>;
const filterFields: FormFieldSchema<FilterValues>[] = [
  {
    name: "queueKey",
    label: msg("Queue key"),
    type: "input",
    placeholder: msg("All queues"),
  },
  { name: "jobKey", label: msg("Job key"), type: "input", placeholder: msg("All jobs") },
  {
    name: "status",
    label: "Status",
    type: "select",
    options: statuses.map((value) => ({ label: queueStatusLabel(value), value })),
  },
];

function canReplay(status: string): status is QueueReplayableStatus {
  return queueReplayableStatuses.includes(status as QueueReplayableStatus);
}

function canCancel(status: string): status is QueueCancellableStatus {
  return queueCancellableStatuses.includes(status as QueueCancellableStatus);
}

function writeParam(params: URLSearchParams, key: string, value: string) {
  if (value) params.set(key, value);
  else params.delete(key);
}

class PartialReplayError extends Error {}

function replayMessage(result: { replayed: number; dispatched: number; dispatchFailed: number; waiting: number }) {
  const parts = [t("{count} replayed", { count: result.replayed }), t("{count} dispatched", { count: result.dispatched })];
  if (result.dispatchFailed) parts.push(t("{count} failed to dispatch", { count: result.dispatchFailed }));
  if (result.waiting) parts.push(t("{count} waiting", { count: result.waiting }));
  return parts.join(", ");
}

export default function QueueExecutionsPage({
  headerActions,
}: {
  headerActions: ReactNode;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const confirm = useConfirm();
  const client = useQueryClient();
  const queueKey = searchParams.get("queueKey")?.trim() ?? "";
  const jobKey = searchParams.get("jobKey")?.trim() ?? "";
  const statusValue = searchParams.get("status");
  const status = statuses.find((item) => item === statusValue) ?? "all";
  useEffect(() => {
    const updated = new URLSearchParams(searchParams);
    let changed = false;
    for (const key of ["queueKey", "jobKey"] as const) {
      const raw = searchParams.get(key);
      if (raw === null) continue;
      const trimmed = raw.trim();
      if (trimmed === raw) continue;
      if (trimmed) updated.set(key, trimmed);
      else updated.delete(key);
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
    pending: batchPending,
    isLocked: batchLocked,
    reset: resetSelection,
    tableSelection,
    selection: batchSelection,
    guard: guardBatch,
  } = useAppDataBatch();
  const [cursors, setCursors] = useState<string[]>([]);
  const filterKey = `${queueKey}\n${jobKey}\n${status}`;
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
    ...(queueKey ? { queueKey } : {}),
    ...(jobKey ? { jobKey } : {}),
    ...(status === "all" ? {} : { status }),
  };
  const jobs = useQuery({
    queryKey: ["internal", "queue", "jobs", queueKey, jobKey, status, cursor, pageSize],
    queryFn: () =>
      queueApi.listJobs({
        limit: pageSize,
        ...(cursor ? { cursor } : {}),
        ...appliedFilters,
      }),
  });
  useReportAgent(filteredStatusReport({
    id: "queue-executions", title: "Queue executions", filters: appliedFilters, states: reportStatuses,
    counts: jobs.data?.stats, status: reportQueryStatus(jobs), refreshing: jobs.isFetching,
  }));
  useRecordListDetails("queue-job", jobs.data?.items ?? [], setSelectedId);
  const detail = useQuery({
    queryKey: ["internal", "queue", "job", selectedId],
    enabled: Boolean(selectedId),
    queryFn: () => queueApi.readJob(selectedId!),
  });
  const replay = useMutation({
    mutationFn: async (input: {
      jobId?: string;
      jobIds?: string[];
      queueKey?: string;
      jobKey?: string;
      statuses?: readonly QueueReplayableStatus[];
    }) => {
      if (input.jobIds) {
        const settled = await Promise.allSettled(
          input.jobIds.map((jobId) =>
            queueApi.replay({
              jobId,
              statuses: [...queueReplayableStatuses],
            }),
          ),
        );
        const succeeded = settled.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : [],
        );
        const failed = settled.length - succeeded.length;
        const sum = succeeded.reduce(
          (total, result) => ({
            replayed: total.replayed + result.replayed,
            dispatched: total.dispatched + result.dispatched,
            dispatchFailed: total.dispatchFailed + result.dispatchFailed,
            waiting: total.waiting + result.waiting,
          }),
          { replayed: 0, dispatched: 0, dispatchFailed: 0, waiting: 0 },
        );
        if (failed === settled.length) {
          const rejected = settled.find((result) => result.status === "rejected");
          throw rejected?.status === "rejected" ? rejected.reason : new Error("Replay failed");
        }
        if (failed > 0) {
          const message = t("{summary}. {count} requests failed.", { summary: replayMessage(sum), count: failed });
          throw succeeded.length > 0 ? new PartialReplayError(message) : new Error(message);
        }
        return sum;
      }
      return queueApi.replay({
        statuses: input.statuses ? [...input.statuses] : [...queueReplayableStatuses],
        ...(input.jobId ? { jobId: input.jobId } : {}),
        ...(input.queueKey ? { queueKey: input.queueKey } : {}),
        ...(input.jobKey ? { jobKey: input.jobKey } : {}),
      });
    },
    onSuccess: async (result) => {
      toast.success(replayMessage(result));
      resetSelection();
      await client.invalidateQueries({ queryKey: ["internal", "queue"] });
    },
    onError: async (error) => {
      toast.error(error instanceof Error ? t(error.message) : t("Replay failed"));
      if (error instanceof PartialReplayError) resetSelection();
      await client.invalidateQueries({ queryKey: ["internal", "queue"] });
    },
  });
  const cancel = useMutation({
    mutationFn: (jobIds: string[]) => queueApi.cancel(jobIds),
    onSuccess: async (result) => {
      toast.success(
        (result.cancelled === 1 ? t("1 queue job cancelled") : t("{cancelled} queue jobs cancelled", { cancelled: result.cancelled })),
      );
      resetSelection();
      await client.invalidateQueries({ queryKey: ["internal", "queue"] });
    },
    onError: (error) =>
      toast.error(error instanceof Error ? t(error.message) : t("Cancel failed")),
  });
  const columns = useMemo<AppTableColumnDef<QueueJob>[]>(
    () => [
      {
        accessorKey: "jobKey",
        size: 460,
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Job")} />
        ),
        meta: { label: "Job", className: "break-all" },
        cell: ({ row }) => (
          <span className="block font-mono text-xs">{row.original.jobKey}</span>
        ),
      },
      {
        accessorKey: "queueKey",
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Queue")} />
        ),
        meta: { label: "Queue" },
      },
      {
        accessorKey: "status",
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Status")} />
        ),
        meta: { label: "Status" },
        cell: ({ row }) => <QueueStatus value={row.original.status} />,
      },
      {
        accessorKey: "attemptCount",
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Attempts")} />
        ),
        meta: { label: "Attempts" },
        cell: ({ row }) =>
          `${row.original.attemptCount}/${row.original.maxAttempts}`,
      },
      {
        accessorKey: "updatedAt",
        size: 220,
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Updated")} />
        ),
        meta: { label: "Updated" },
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
  const filters = { queueKey, jobKey, status } satisfies FilterValues;
  const replayStatuses = canReplay(status) ? [status] : [...queueReplayableStatuses];
  const retryScope = [
    queueKey ? `queue ${queueKey}` : "",
    jobKey ? `job ${jobKey}` : "",
    canReplay(status) ? `status ${status}` : "",
  ].filter(Boolean).join(" and ");
  const selectedReplayableJobs = (jobs.data?.items ?? []).filter(
    (job) => selection[job.id] && canReplay(job.status),
  );
  const selectedCancellableJobs = (jobs.data?.items ?? []).filter(
    (job) => selection[job.id] && canCancel(job.status),
  );
  const selectionActions = [
    ...(selectedReplayableJobs.length > 0
      ? [{
          key: "retry-selected",
          label: t("Retry selected ({length})", { length: selectedReplayableJobs.length }),
          variant: "default" as const,
          disabled: replay.isPending || cancel.isPending,
          onClick: () => {
            if (batchLocked()) return;
            const jobIds = selectedReplayableJobs.map((job) => job.id);
            void guardBatch(async () => {
              if (
                !(await confirm({
                  title: t("Retry {length} selected Queue jobs?", { length: jobIds.length }),
                  description: msg("Selected failed jobs are recorded again and dispatched now."),
                  confirmText: msg("Retry selected"),
                }))
              )
                return;
              try {
                await replay.mutateAsync({ jobIds });
              } catch {
                // The mutation reports its own error.
              }
            });
          },
        }]
      : []),
    ...(selectedCancellableJobs.length > 0
      ? [{
          key: "cancel-selected",
          label: t("Cancel selected ({length})", { length: selectedCancellableJobs.length }),
          variant: "outline" as const,
          disabled: replay.isPending || cancel.isPending,
          onClick: () => {
            if (batchLocked()) return;
            const jobIds = selectedCancellableJobs.map((job) => job.id);
            void guardBatch(async () => {
              if (
                !(await confirm({
                  title: t("Cancel {length} selected Queue jobs?", { length: jobIds.length }),
                  description: msg("Waiting jobs stop. A job that is already running may finish its current attempt, and it will not be retried."),
                  confirmText: msg("Cancel selected"),
                }))
              )
                return;
              try {
                await cancel.mutateAsync(jobIds);
              } catch {
                // The mutation reports its own error.
              }
            });
          },
        }]
      : []),
  ];
  const applyFilters = (values: FilterValues) => {
    if (batchLocked()) return;
    const nextQueueKey = values.queueKey.trim();
    const nextJobKey = values.jobKey.trim();
    const updated = new URLSearchParams(searchParams);
    updated.set("view", "executions");
    writeParam(updated, "queueKey", nextQueueKey);
    writeParam(updated, "jobKey", nextJobKey);
    if (values.status === "all") updated.delete("status");
    else updated.set("status", values.status);
    setSearchParams(updated, { replace: true });
  };
  const selectedJob = detail.data?.job;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("Queue executions")}
        description={t("Persisted jobs. Retry failed ones, or cancel jobs that are waiting or running.")}
      >
        {headerActions}
      </PageHeader>
      <AppDataView<FilterValues, QueueJob>
        filterForm={{
          urlQuery: false,
          schema: filterSchema,
          defaultValues: filters,
          fields: filterFields,
          layout: { columns: { base: 1, md: 3 }, maxWidth: "full" },
          disabled: batchPending,
          onSubmit: async (values) => applyFilters(values),
          onReset: () => applyFilters({ queueKey: "", jobKey: "", status: "all" }),
        }}
        toolbar={{
          showFilterToggle: true,
          filterCount: [queueKey, jobKey, status === "all" ? "" : status].filter(Boolean)
            .length,
          leftActions: [
            {
              key: "retry-failed",
              label: retryScope ? t("Retry failed in {retryScope}", { retryScope: retryScope }) : t("Retry failed"),
              variant: "default",
              disabled: batchPending || replay.isPending || cancel.isPending,
              onClick: () => {
                if (batchLocked()) return;
                void guardBatch(async () => {
                  if (
                    !(await confirm({
                      title: msg("Retry failed Queue jobs?"),
                      description: retryScope
                        ? t("Failed jobs in {retryScope} are recorded again and dispatched now. Any that do not fit in this request stay recorded for the background loop.", { retryScope: retryScope })
                        : msg("Failed jobs are recorded again and dispatched now. Any that do not fit in this request stay recorded for the background loop."),
                      confirmText: msg("Retry failed jobs"),
                    }))
                  )
                    return;
                  try {
                    await replay.mutateAsync({
                      statuses: replayStatuses,
                      ...(queueKey ? { queueKey } : {}),
                      ...(jobKey ? { jobKey } : {}),
                    });
                  } catch {
                    // The mutation reports its own error.
                  }
                });
              },
            },
          ],
          selection: batchSelection(
            selectedReplayableJobs.length + selectedCancellableJobs.length,
            selectionActions,
          ),
          right: (
            <AppDataViewOptions<QueueJob>
              columns={columns}
              columnVisibility={columnVisibility}
              columnOrder={columnOrder}
              onColumnVisibilityChange={setColumnVisibility}
              onColumnOrderChange={setColumnOrder}
            />
          ),
        }}
        table={{
          data: [...(jobs.data?.items ?? [])],
          columns,
          getRowId: (job) => job.id,
          isLoading: jobs.isLoading,
          isError: jobs.isError && jobs.data === undefined,
          errorMessage: jobs.error instanceof Error ? jobs.error.message : msg("Failed to load queue jobs."),
          emptyMessage: msg("No queue jobs match the filters."),
          columnVisibility,
          onColumnVisibilityChange: setColumnVisibility,
          columnOrder,
          onColumnOrderChange: setColumnOrder,
          enableRowSelection: (job) => canReplay(job.status) || canCancel(job.status),
          ...tableSelection,
          rowSelection: selection,
        }}
        cursorPagination={{
          total: jobs.data?.stats.total,
          page: activeCursors.length + 1,
          pageSize,
          pageSizeOptions: [10, 20, 50, 100],
          hasNext: Boolean(jobs.data?.nextCursor),
          disabled: jobs.isFetching || batchPending,
          isLocked: batchLocked,
          onPrevious: () => {
            const expectedLast = activeCursors.at(-1);
            setCursors((current) =>
              current.at(-1) === expectedLast ? current.slice(0, -1) : current,
            );
            resetSelection();
          },
          onNext: () => {
            const next = jobs.data?.nextCursor;
            if (!next) return;
            setCursors((current) =>
              current.at(-1) === next ? current : [...current, next],
            );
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
        agentLabel="Job details"
        title={t("Job details")}
        description={selectedJob?.jobKey}
        size="editor"
        bodyClassName="px-4 pb-4"
      >
        {selectedId && (
          <RecordDetailsAgent
            recordType="queue-job"
            recordId={selectedId}
            source={detail.data}
            status={reportQueryStatus({ ...detail, data: selectedJob?.id === selectedId ? detail.data : undefined })}
            refreshing={detail.isFetching}
            record={selectedJob && {
              queueKey: selectedJob.queueKey, jobKey: selectedJob.jobKey, status: selectedJob.status,
              attemptCount: selectedJob.attemptCount, maxAttempts: selectedJob.maxAttempts, runAt: selectedJob.runAt,
              availableAt: selectedJob.availableAt, dispatchedAt: selectedJob.dispatchedAt, completedAt: selectedJob.completedAt,
              leaseUntil: selectedJob.leaseUntil, updatedAt: selectedJob.updatedAt,
              hasError: Boolean(selectedJob.errorMessage),
            }}
            attempts={detail.data?.attempts}
          />
        )}
        {detail.isError && !detail.data ? (
          <p className="text-sm text-destructive">
            {detail.error instanceof Error ? t(detail.error.message) : t("Queue job unavailable")}
          </p>
        ) : detail.data ? (
          <div className="grid gap-4">
            <div className="flex items-center gap-3">
              <h3 className="font-medium">{t("Detail")}</h3>
              <QueueStatus value={detail.data.job.status} />
              <div className="ml-auto flex gap-2">
                {canCancel(detail.data.job.status) ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={batchPending || cancel.isPending || replay.isPending}
                    onClick={() => {
                      const job = detail.data?.job;
                      if (!job || batchLocked()) return;
                      void guardBatch(async () => {
                        if (
                          !(await confirm({
                            title: msg("Cancel this Queue job?"),
                            description: job.status === "running"
                              ? msg("This job may finish its current attempt. It will not be retried.")
                              : msg("This waiting job will not be dispatched."),
                            confirmText: msg("Cancel job"),
                          }))
                        )
                          return;
                        try {
                          await cancel.mutateAsync([job.id]);
                        } catch {
                          // The mutation reports its own error.
                        }
                      });
                    }}
                  >
                    <Ban />
                    {t("Cancel")}</Button>
                ) : null}
                {canReplay(detail.data.job.status) ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={batchPending || replay.isPending || cancel.isPending}
                    onClick={() => {
                      const job = detail.data?.job;
                      if (!job || batchLocked()) return;
                      void guardBatch(async () => {
                        if (
                          !(await confirm({
                            title: msg("Replay this Queue job?"),
                            description: msg("This failed job is recorded again and dispatched now."),
                            confirmText: msg("Replay job"),
                          }))
                        )
                          return;
                        try {
                          await replay.mutateAsync({ jobId: job.id });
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
            </div>
            <JsonBlock value={detail.data.job} />
            <h3 className="font-medium">{t("Payload")}</h3>
            <JsonBlock value={detail.data.job.payload} />
            <h3 className="font-medium">{t("Attempts")}</h3>
            <JsonBlock value={detail.data.attempts} />
          </div>
        ) : (
          <Spinner />
        )}
      </PageSheet>
    </div>
  );
}
