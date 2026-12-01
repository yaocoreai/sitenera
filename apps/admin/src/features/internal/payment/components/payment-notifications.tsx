import { PaymentEmpty } from "./payment-empty";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { paymentApi } from "@admin/api/modules/payment";
import { t, msg } from "@admin/common/i18n";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { EventStatus, eventStatusLabel } from "@admin/features/internal/event/public";
import { useComponentAgent } from "@admin/common/agent/components";
import { dataAgent } from "@admin/common/data/agent";
import { paymentNotificationAgent } from "./payment-notification-agent";

export function PaymentNotifications({ checkoutId, deliveryId, jobId }: { checkoutId: string; deliveryId?: string; jobId?: string }) {
  const [page, setPage] = useState(1);
  const client = useQueryClient();
  const confirm = useConfirm();
  const queryKey = ["internal", "payment", "notifications", checkoutId, page, deliveryId, jobId];
  const query = useQuery({ queryKey, queryFn: () => paymentApi.notifications(checkoutId, page, deliveryId, jobId), refetchInterval: 5000 });
  const revision = useMemo(() => crypto.randomUUID(), [checkoutId, deliveryId, jobId, page, query.data]);
  useComponentAgent("detail", () => paymentNotificationAgent({
    checkoutId, deliveryId, jobId, page, status: query.isPending ? "loading" : query.isError ? "error" : "ready",
    refreshing: query.isFetching, items: query.data?.items ?? [], hasNext: query.data?.hasNext ?? false,
  }, revision));
  const cursor = !deliveryId && !jobId && !query.isError && query.data?.items.length ? {
    page, hasNext: query.data.hasNext, onPrevious: () => setPage(page - 1), onNext: () => setPage(page + 1),
  } : undefined;
  useComponentAgent("data", () => dataAgent({ cursor }), !!cursor);
  const retry = useMutation({ mutationFn: (input: { id: string; publication: boolean }) => input.publication ? paymentApi.retryPublication(checkoutId, input.id) : paymentApi.retryNotification(checkoutId, input.id), onSuccess: async (result) => { if (result.dispatchFailed || result.waiting) toast.warning(t("Notification retry saved; waiting for background delivery.")); else toast.success(t("Notification queued for retry.")); await client.invalidateQueries({ queryKey }); }, onError: (error) => toast.error(error instanceof Error ? t(error.message) : t("Could not retry notification.")) });
  useEffect(() => {
    if (query.data && !query.isError && !query.data.items.length && page > 1) setPage((value) => value - 1);
  }, [page, query.data, query.isError]);
  if (query.isPending) return <p className="p-4 text-sm text-muted-foreground">{t("Loading...")}</p>;
  if (query.isError) return <PaymentEmpty error description={msg("Could not load business notifications.")} />;
  if (!query.data.items.length) return <PaymentEmpty description={msg("No payment events have been recorded.")} />;
  return <div className="space-y-4 p-4">{query.data.items.map((item) => <div key={`${item.eventKey}:${item.objectId}:${item.version}`} className="space-y-3 rounded-lg border p-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-mono text-xs">{item.eventKey}</span>{item.event ? <EventStatus value={item.event.status} /> : <Badge variant="outline">{t("Pending publication")}</Badge>}</div>
    <div className="break-all font-mono text-xs text-muted-foreground">{item.objectId} · v{item.version}</div>
    {item.event && item.publication && ["dead_letter", "unknown_outcome"].includes(item.publication.status) && <div className="space-y-2 text-sm"><p>{t("Status")}: {t(eventStatusLabel(item.publication.status))} · {t("Attempts: {count} / {max}", { count: item.publication.attemptCount, max: item.publication.maxAttempts })}</p>{item.publication.error && <p className="break-words text-destructive">{item.publication.error}</p>}<Button variant="outline" size="sm" disabled={retry.isPending} onClick={() => retry.mutate({ id: item.publication!.id, publication: true })}>{t("Retry event publication")}</Button></div>}
    {item.event === null ? <div className="space-y-2 text-sm"><PaymentEmpty description={msg("Waiting for the payment event to be published.")} />{item.publication && <><p>{t("Status")}: {t(eventStatusLabel(item.publication.status))} · {t("Attempts: {count} / {max}", { count: item.publication.attemptCount, max: item.publication.maxAttempts })}</p>{item.publication.error && <p className="break-words text-destructive">{item.publication.error}</p>}{["dead_letter", "unknown_outcome"].includes(item.publication.status) && <Button variant="outline" size="sm" disabled={retry.isPending} onClick={() => retry.mutate({ id: item.publication!.id, publication: true })}>{t("Retry event publication")}</Button>}</>}</div> : item.event.deliveries.length === 0 ? <PaymentEmpty description={msg("No business delivery records are available.")} /> : item.event.deliveries.map((delivery) => <div key={delivery.id} className="space-y-2 border-t pt-3 text-sm"><div className="flex flex-wrap items-center justify-between gap-2"><span className="break-all font-mono text-xs">{delivery.subscriberKey}</span><EventStatus value={delivery.status} /></div><p className="text-muted-foreground">{t("Attempts: {count} / {max}", { count: delivery.attemptCount, max: delivery.maxAttempts })}</p>{delivery.error && <p className="break-words text-destructive">{delivery.error}</p>}{["dead_letter", "unknown_outcome"].includes(delivery.status) && <Button variant="outline" size="sm" disabled={retry.isPending} onClick={() => void (async () => { if (await confirm({ title: msg("Retry business notification?"), description: msg("The business may already have processed this event. Retry sends the same event and does not create a payment."), confirmText: "Retry business notification" })) retry.mutate({ id: delivery.id, publication: false }); })()}>{t("Retry business notification")}</Button>}</div>)}
  </div>)}{cursor && <div className="flex items-center justify-center gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={cursor.onPrevious}>{t("Previous")}</Button><span className="text-sm text-muted-foreground">{t("Page {page}", { page })}</span><Button variant="outline" size="sm" disabled={!cursor.hasNext} onClick={cursor.onNext}>{t("Next")}</Button></div>}</div>;
}
