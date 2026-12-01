import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ColumnOrderState, RowSelectionState, VisibilityState } from "@tanstack/react-table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { useSearchParams } from "react-router";

import {
  eventApi,
  eventReplayableStatuses,
  type EventDelivery,
  type EventReplayableStatus,
  type EventReplayResult,
} from "@admin/api/modules/event";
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
import { EventStatus, eventStatusLabel } from "../components/event-status";
import { JsonBlock } from "../components/json-block";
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
] as const;
const reportStatuses = statuses.slice(1).map((key) => ({ key, label: eventStatusLabel(key) }));
const filterSchema = z.object({
  eventKey: z.string(),
  subscriberKey: z.string(),
  eventId: z.string(),
  status: z.enum(statuses),
});
type FilterValues = z.infer<typeof filterSchema>;
const filterFields: FormFieldSchema<FilterValues>[] = [
  { name: "eventKey", label: msg("Event key"), type: "input", placeholder: msg("All events") },
  {
    name: "subscriberKey",
    label: msg("Subscriber key"),
    type: "input",
    placeholder: msg("All subscribers"),
  },
  { name: "eventId", label: msg("Event id"), type: "input", placeholder: msg("All event ids") },
  {
    name: "status",
    label: "Status",
    type: "select",
    options: statuses.map((value) => ({ label: eventStatusLabel(value), value })),
  },
];

function canReplay(status: string): status is EventReplayableStatus {
  return eventReplayableStatuses.includes(status as EventReplayableStatus);
}

function writeParam(params: URLSearchParams, key: string, value: string) {
  if (value) params.set(key, value);
  else params.delete(key);
}

function replayMessage(result: EventReplayResult) {
  const parts = [t("{count} replayed", { count: result.replayed }), t("{count} dispatched", { count: result.dispatched })];
  if (result.dispatchFailed) parts.push(t("{count} failed to dispatch", { count: result.dispatchFailed }));
  if (result.waiting) parts.push(t("{count} waiting", { count: result.waiting }));
  return parts.join(", ");
}

export default function EventDeliveriesPage({ headerActions }: { headerActions: ReactNode }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const confirm = useConfirm();
  const client = useQueryClient();
  const eventKey = searchParams.get("eventKey")?.trim() ?? "";
  const subscriberKey = searchParams.get("subscriberKey")?.trim() ?? "";
  const eventId = searchParams.get("eventId")?.trim() ?? "";
  const statusValue = searchParams.get("status");
  const status = statuses.find((item) => item === statusValue) ?? "all";
  useEffect(() => {
    const updated = new URLSearchParams(searchParams);
    let changed = false;
    for (const key of ["eventKey", "subscriberKey", "eventId"] as const) {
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
    setRowSelection,
    pending: batchPending,
    isLocked: batchLocked,
    reset: resetSelection,
    tableSelection,
    selection: batchSelection,
    guard: guardBatch,
  } = useAppDataBatch();
  const [cursors, setCursors] = useState<string[]>([]);
  const filterKey = `${eventKey}\n${subscriberKey}\n${eventId}\n${status}`;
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
    ...(eventKey ? { eventKey } : {}),
    ...(subscriberKey ? { subscriberKey } : {}),
    ...(eventId ? { eventId } : {}),
    ...(status === "all" ? {} : { status }),
  };
  const deliveries = useQuery({
    queryKey: [
      "internal",
      "event",
      "deliveries",
      eventKey,
      subscriberKey,
      eventId,
      status,
      cursor,
      pageSize,
    ],
    queryFn: () =>
      eventApi.listDeliveries({
        limit: pageSize,
        ...(cursor ? { cursor } : {}),
        ...appliedFilters,
      }),
  });
  useReportAgent(filteredStatusReport({
    id: "event-deliveries", title: "Event deliveries", filters: appliedFilters, states: reportStatuses,
    counts: deliveries.data?.stats, status: reportQueryStatus(deliveries), refreshing: deliveries.isFetching,
  }));
  useRecordListDetails("event-delivery", deliveries.data?.items ?? [], setSelectedId);
  useEffect(() => {
    const items = deliveries.data?.items;
    if (!items) return;
    const replayable = new Set(
      items.filter((delivery) => canReplay(delivery.status)).map((delivery) => delivery.id),
    );
    setRowSelection((current) => {
      let changed = false;
      const next: RowSelectionState = {};
      for (const [id, selected] of Object.entries(current)) {
        if (selected && replayable.has(id)) next[id] = true;
        else changed = true;
      }
      return changed ? next : current;
    });
  }, [deliveries.data]);
  const detail = useQuery({
    queryKey: ["internal", "event", "delivery", selectedId],
    enabled: Boolean(selectedId),
    queryFn: () => eventApi.readDelivery(selectedId!),
  });
  const replay = useMutation({
    mutationFn: (input: {
      deliveryId?: string;
      deliveryIds?: string[];
      eventKey?: string;
      subscriberKey?: string;
      eventId?: string;
      statuses?: readonly EventReplayableStatus[];
    }) =>
      eventApi.replay({
        statuses: input.statuses ? [...input.statuses] : [...eventReplayableStatuses],
        ...(input.deliveryId ? { deliveryId: input.deliveryId } : {}),
        ...(input.deliveryIds ? { deliveryIds: input.deliveryIds } : {}),
        ...(input.eventKey ? { eventKey: input.eventKey } : {}),
        ...(input.subscriberKey ? { subscriberKey: input.subscriberKey } : {}),
        ...(input.eventId ? { eventId: input.eventId } : {}),
      }),
    onSuccess: async (result) => {
      const message = replayMessage(result);
      if (result.dispatchFailed > 0) toast.error(message);
      else toast.success(message);
      await client.invalidateQueries({ queryKey: ["internal", "event"] });
    },
    onError: async (error) => {
      toast.error(error instanceof Error ? t(error.message) : t("Replay failed"));
      await client.invalidateQueries({ queryKey: ["internal", "event"] });
    },
  });
  const columns = useMemo<AppTableColumnDef<EventDelivery>[]>(
    () => [
      {
        accessorKey: "eventKey",
        size: 360,
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Event")} />,
        meta: { label: "Event", className: "break-all" },
        cell: ({ row }) => <span className="block font-mono text-xs">{row.original.eventKey}</span>,
      },
      {
        accessorKey: "subscriberKey",
        size: 360,
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Subscriber")} />,
        meta: { label: "Subscriber", className: "break-all" },
        cell: ({ row }) => (
          <span className="block font-mono text-xs">{row.original.subscriberKey}</span>
        ),
      },
      {
        accessorKey: "queueKey",
        header: "Queue",
        meta: { label: "Queue" },
      },
      {
        accessorKey: "status",
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Status")} />,
        meta: { label: "Status" },
        cell: ({ row }) => <EventStatus value={row.original.status} />,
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
  const filters = { eventKey, subscriberKey, eventId, status } satisfies FilterValues;
  const replayStatuses = canReplay(status) ? [status] : [...eventReplayableStatuses];
  const retryScope = [
    eventKey ? `event ${eventKey}` : "",
    subscriberKey ? `subscriber ${subscriberKey}` : "",
    eventId ? `event id ${eventId}` : "",
    canReplay(status) ? `status ${status}` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  const selectedReplayable = (deliveries.data?.items ?? []).filter(
    (delivery) => selection[delivery.id] && canReplay(delivery.status),
  );
  const applyFilters = (values: FilterValues) => {
    if (batchLocked()) return;
    const updated = new URLSearchParams(searchParams);
    updated.set("view", "deliveries");
    writeParam(updated, "eventKey", values.eventKey.trim());
    writeParam(updated, "subscriberKey", values.subscriberKey.trim());
    writeParam(updated, "eventId", values.eventId.trim());
    if (values.status === "all") updated.delete("status");
    else updated.set("status", values.status);
    setSearchParams(updated, { replace: true });
  };
  const selectedDelivery = detail.data?.delivery;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("Event deliveries")}
        description={t("Persisted deliveries. Dispatch failed ones again.")}
      >
        {headerActions}
      </PageHeader>
      <AppDataView<FilterValues, EventDelivery>
        filterForm={{
          urlQuery: false,
          schema: filterSchema,
          defaultValues: filters,
          fields: filterFields,
          layout: { columns: { base: 1, md: 2 }, maxWidth: "full" },
          disabled: batchPending,
          onSubmit: async (values) => applyFilters(values),
          onReset: () =>
            applyFilters({ eventKey: "", subscriberKey: "", eventId: "", status: "all" }),
        }}
        toolbar={{
          showFilterToggle: true,
          filterCount: [eventKey, subscriberKey, eventId, status === "all" ? "" : status].filter(
            Boolean,
          ).length,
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
                      title: msg("Retry failed event deliveries?"),
                      description: retryScope
                        ? t("Failed deliveries in {retryScope} are recorded again and dispatched now. Any that do not fit in this request stay recorded for the background loop.", { retryScope: retryScope })
                        : msg("Failed deliveries are recorded again and dispatched now. Any that do not fit in this request stay recorded for the background loop."),
                      confirmText: msg("Retry failed deliveries"),
                    }))
                  )
                    return;
                  try {
                    await replay.mutateAsync({
                      statuses: replayStatuses,
                      ...(eventKey ? { eventKey } : {}),
                      ...(subscriberKey ? { subscriberKey } : {}),
                      ...(eventId ? { eventId } : {}),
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
              label: t("Retry selected ({length})", { length: selectedReplayable.length }),
              variant: "default",
              disabled: replay.isPending,
              onClick: () => {
                if (batchLocked() || replay.isPending) return;
                const deliveryIds = selectedReplayable.map((delivery) => delivery.id);
                void guardBatch(async () => {
                  if (
                    !(await confirm({
                      title: t("Retry {length} selected deliveries?", { length: deliveryIds.length }),
                      description: msg("Selected failed deliveries are recorded again and dispatched now."),
                      confirmText: msg("Retry selected"),
                    }))
                  )
                    return;
                  try {
                    await replay.mutateAsync({ deliveryIds });
                  } catch {
                    // The mutation reports its own error.
                  }
                });
              },
            },
          ]),
          right: (
            <AppDataViewOptions<EventDelivery>
              columns={columns}
              columnVisibility={columnVisibility}
              columnOrder={columnOrder}
              onColumnVisibilityChange={setColumnVisibility}
              onColumnOrderChange={setColumnOrder}
            />
          ),
        }}
        table={{
          data: [...(deliveries.data?.items ?? [])],
          columns,
          getRowId: (delivery) => delivery.id,
          isLoading: deliveries.isLoading,
          isError: deliveries.isError && deliveries.data === undefined,
          errorMessage:
            deliveries.error instanceof Error
              ? deliveries.error.message
              : msg("Failed to load event deliveries."),
          emptyMessage: msg("No event deliveries match the filters."),
          columnVisibility,
          onColumnVisibilityChange: setColumnVisibility,
          columnOrder,
          onColumnOrderChange: setColumnOrder,
          enableRowSelection: (delivery) => canReplay(delivery.status),
          ...tableSelection,
          rowSelection: selection,
        }}
        cursorPagination={{
          total: deliveries.data?.stats.total,
          page: activeCursors.length + 1,
          pageSize,
          pageSizeOptions: [10, 20, 50, 100],
          hasNext: Boolean(deliveries.data?.nextCursor),
          disabled: deliveries.isFetching || batchPending,
          isLocked: batchLocked,
          onPrevious: () => {
            const expectedLast = activeCursors.at(-1);
            setCursors((current) =>
              current.at(-1) === expectedLast ? current.slice(0, -1) : current,
            );
            resetSelection();
          },
          onNext: () => {
            const next = deliveries.data?.nextCursor;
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
        agentLabel="Delivery details"
        title={t("Delivery details")}
        description={selectedDelivery?.subscriberKey}
        size="editor"
        bodyClassName="px-4 pb-4"
      >
        {selectedId && (
          <RecordDetailsAgent
            recordType="event-delivery"
            recordId={selectedId}
            source={detail.data}
            status={reportQueryStatus({ ...detail, data: selectedDelivery?.id === selectedId ? detail.data : undefined })}
            refreshing={detail.isFetching}
            record={selectedDelivery && {
              eventId: selectedDelivery.eventId, eventKey: selectedDelivery.eventKey, eventVersion: selectedDelivery.eventVersion,
              eventStatus: selectedDelivery.eventStatus, subscriberKey: selectedDelivery.subscriberKey, queueKey: selectedDelivery.queueKey,
              status: selectedDelivery.status, attemptCount: selectedDelivery.attemptCount, maxAttempts: selectedDelivery.maxAttempts,
              availableAt: selectedDelivery.availableAt, dispatchedAt: selectedDelivery.dispatchedAt, handledAt: selectedDelivery.handledAt,
              leaseUntil: selectedDelivery.leaseUntil, updatedAt: selectedDelivery.updatedAt,
              hasError: Boolean(selectedDelivery.errorMessage),
            }}
            attempts={detail.data?.attempts}
          />
        )}
        {detail.isError && !detail.data ? (
          <p className="text-sm text-destructive">
            {detail.error instanceof Error ? t(detail.error.message) : t("Event delivery unavailable")}
          </p>
        ) : detail.data ? (
          <div className="grid gap-4">
            <div className="flex items-center gap-3">
              <h3 className="font-medium">{t("Detail")}</h3>
              <EventStatus value={detail.data.delivery.status} />
              {canReplay(detail.data.delivery.status) ? (
                <Button
                  className="ml-auto"
                  size="sm"
                  variant="outline"
                  disabled={batchPending || replay.isPending}
                  onClick={() => {
                    const delivery = detail.data?.delivery;
                    if (!delivery || batchLocked() || replay.isPending) return;
                    void guardBatch(async () => {
                      if (
                        !(await confirm({
                          title: msg("Replay this event delivery?"),
                          description: msg("This failed delivery is recorded again and dispatched now."),
                          confirmText: msg("Replay delivery"),
                        }))
                      )
                        return;
                      try {
                        await replay.mutateAsync({ deliveryId: delivery.id });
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
            <JsonBlock value={detail.data.delivery} />
            <h3 className="font-medium">{t("Event")}</h3>
            <JsonBlock value={detail.data.event ?? null} />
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
