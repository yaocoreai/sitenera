import { PaymentEmpty } from "./payment-empty";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { paymentApi, type FailedPaymentPublication } from "@admin/api/modules/payment";
import { useComponentAgent } from "@admin/common/agent/components";
import { recordListDetailsAgent } from "@admin/common/agent/record-details";
import { definePageAction } from "@admin/common/agent/runtime";
import { dataAgent } from "@admin/common/data/agent";
import { t, msg } from "@admin/common/i18n";
import { useReportAgent, type ReportMetric } from "@admin/common/report";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@admin/common/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@admin/common/ui/table";
import { formatCompactCount } from "@admin/common/utils/format";
import { EventStatus } from "@admin/features/internal/event/public";
import { PaymentNotifications } from "./payment-notifications";

const failureKinds = ["notifications", "publications"] as const;
type FailureKind = typeof failureKinds[number];
type FailurePage = { items: readonly (FailedPaymentPublication & { subscriberKey?: string })[]; page: number; hasNext: boolean; total: number };

const failureMetrics: readonly ReportMetric[] = [
  { id: "failedNotifications", label: msg("Business notifications"), unit: { kind: "count" } },
  { id: "failedPublications", label: msg("Event publications"), unit: { kind: "count" } },
];

function useFailures(kind: FailureKind, page: number) {
  return useQuery({ queryKey: ["internal", "payment", `failed-${kind}`, page], queryFn: async (): Promise<FailurePage> => kind === "notifications" ? paymentApi.failedNotifications(page) : paymentApi.failedPublications(page), refetchInterval: 5000 });
}

export function PaymentFailures() {
  const notifications = useFailures("notifications", 1);
  const publications = useFailures("publications", 1);
  const [kind, setKind] = useState<FailureKind>("notifications");
  useComponentAgent("detail", () => ({
    context: { recordType: "payment-processing-failures", surface: "tabs", activeTab: kind },
    actions: {
      selectFailureTab: definePageAction({
        interfaceOnly: true,
        description: "Select the existing failed notification or failed publication tab. Read the newly mounted list before opening a record.",
        input: z.strictObject({ tab: z.enum(failureKinds) }),
        run: ({ tab }) => {
          setKind(tab);
          return { status: "ok", output: { requestedTab: tab } };
        },
      }),
    },
  }));
  useReportAgent({
    id: "payment-processing-failures", title: msg("Payment processing failures"),
    status: notifications.isError || publications.isError ? "error" : notifications.isPending || publications.isPending ? "loading" : "ready",
    refreshing: notifications.isFetching || publications.isFetching,
    notes: [
      "These totals come from the current Service's failure lists. They are independent of the payment environment switch and chart date range.",
      "Business notifications count failed or uncertain deliveries. Event publications count failures to publish payment events to business subscribers.",
    ],
    metrics: failureMetrics,
    summary: {
      failedNotifications: notifications.isError ? null : notifications.data?.total ?? null,
      failedPublications: publications.isError ? null : publications.data?.total ?? null,
    },
    datasets: [],
  });
  return <Tabs value={kind} onValueChange={(value) => setKind(value as FailureKind)}>
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:grid">
        <CardTitle>{t("Payment processing failures")}</CardTitle>
        <CardDescription>{t(kind === "notifications" ? msg("Deliveries that exhausted retries or have an unknown outcome.") : msg("Events that could not be published to business subscribers."))}</CardDescription>
        <CardAction className="max-w-full self-start"><TabsList><TabsTrigger value="notifications">{t("Business notifications")}{(notifications.data?.total ?? 0) > 0 && <Badge variant="secondary" className="tabular-nums">{formatCompactCount(notifications.data!.total)}</Badge>}</TabsTrigger><TabsTrigger value="publications">{t("Event publications")}{(publications.data?.total ?? 0) > 0 && <Badge variant="secondary" className="tabular-nums">{formatCompactCount(publications.data!.total)}</Badge>}</TabsTrigger></TabsList></CardAction>
      </CardHeader>
      <CardContent>{failureKinds.map((value) => <TabsContent key={value} value={value}><FailureTable kind={value} /></TabsContent>)}</CardContent>
    </Card>
  </Tabs>;
}

function FailureTable({ kind }: { kind: FailureKind }) {
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<{ checkoutId: string; deliveryId?: string; jobId?: string } | null>(null);
  const query = useFailures(kind, page);
  const listStatus = query.isPending ? "loading" : query.isError ? "error" : "ready";
  const ready = !query.isError && !query.isPending;
  const items = ready ? query.data.items : [];
  const openNotification = (id: string) => {
    const item = items.find((row) => row.id === id);
    if (item?.checkoutId) setSelected({ checkoutId: item.checkoutId, ...(kind === "notifications" ? { deliveryId: id } : { jobId: id }) });
  };
  const cursor = ready && items.length ? {
    page, hasNext: query.data.hasNext, total: query.data.total,
    onPrevious: () => setPage((value) => value - 1), onNext: () => setPage((value) => value + 1),
  } : undefined;
  useComponentAgent("data", () => dataAgent({ cursor }), !!cursor);
  useComponentAgent("detail", () => {
    const openable = items.filter(({ checkoutId }) => !!checkoutId);
    const list = recordListDetailsAgent(`payment-failed-${kind}`, openable, openNotification);
    return {
      context: { ...list.context, page, status: listStatus, refreshing: query.isFetching },
      actions: {
        ...(openable.length ? list.actions : {}),
        inspect: definePageAction({
          readOnly: true,
          description: "Read the visible failure rows, their statuses and the checkout IDs that can open the notification panel.",
          input: z.strictObject({}),
          run: () => ({ status: "ok", output: {
            page, status: listStatus, refreshing: query.isFetching, hasNext: ready ? query.data.hasNext : null,
            rows: items.map(({ id, eventKey, checkoutId, status, updatedAt, subscriberKey }) =>
              ({ id, eventKey, checkoutId, status, updatedAt, subscriberKey: subscriberKey ?? null })),
          } }),
        }),
      },
    };
  });
  useEffect(() => {
    if (query.data && !query.isError && !query.data.items.length && page > 1) setPage((value) => value - 1);
  }, [page, query.data, query.isError]);
  return <>
    {query.isPending ? <p className="text-sm text-muted-foreground">{t("Loading...")}</p> : query.isError ? <PaymentEmpty error description={kind === "notifications" ? msg("Could not load business notifications.") : msg("Could not load payment event publications.")} /> : !query.data.items.length ? <PaymentEmpty description={kind === "notifications" ? msg("No business notifications need attention.") : msg("No payment event publications need attention.")} /> : <div className="space-y-4">
      <Table><TableHeader><TableRow><TableHead>{t("Event")}</TableHead>{kind === "notifications" && <TableHead>{t("Subscriber")}</TableHead>}<TableHead>{t("Status")}</TableHead><TableHead>{t("Updated")}</TableHead><TableHead className="text-right">{t("Actions")}</TableHead></TableRow></TableHeader><TableBody>
        {query.data.items.map((item) => <TableRow key={item.id}>
          <TableCell className="font-mono text-xs">{item.eventKey ?? item.id}</TableCell>
          {kind === "notifications" && <TableCell className="font-mono text-xs">{item.subscriberKey ?? "—"}</TableCell>}
          <TableCell><EventStatus value={item.status} /></TableCell><TableCell>{item.updatedAt}</TableCell>
          <TableCell className="text-right">{item.checkoutId ? <Button variant="outline" size="sm" onClick={() => openNotification(item.id)}>{t("Business notifications")}</Button> : <span className="text-sm text-muted-foreground">{t("Payment record unavailable")}</span>}</TableCell>
        </TableRow>)}
      </TableBody></Table>
      {cursor && <div className="flex items-center justify-center gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={cursor.onPrevious}>{t("Previous")}</Button><span className="text-sm text-muted-foreground">{t("Page {page}", { page })}</span><Button variant="outline" size="sm" disabled={!cursor.hasNext} onClick={cursor.onNext}>{t("Next")}</Button></div>}
    </div>}
    <PageSheet open={selected !== null} onOpenChange={(open) => { if (!open) setSelected(null); }} title="Business notifications" description={msg("Payment status and business notification status are recorded separately.")} size="editor">
      {selected && <PaymentNotifications {...selected} />}
    </PageSheet>
  </>;
}
