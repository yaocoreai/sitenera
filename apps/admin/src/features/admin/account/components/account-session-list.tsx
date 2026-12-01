import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";

import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import { SummaryLine } from "@admin/common/form/object/object-summary-media";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { Button } from "@admin/common/ui/button";
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@admin/common/ui/card";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { adminSessionApi, type AdminAuthenticationSession } from "@admin/api/modules/admin-session";
import { intlLocale, t, msg } from "@admin/common/i18n";

function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? t(error.message) : t(fallback);
}

function formatDateTime(value: string | null | undefined) {
  if (!value) return t("Not recorded");
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(intlLocale(), {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(parsed);
}

function sessionDetail(session: AdminAuthenticationSession) {
  return [
    t(session.clientType || "Unknown"),
    formatDateTime(session.createdAt || session.lastSeenAt),
    session.ipAddress,
    t(session.current ? msg("Current session") : msg("Other session")),
  ].filter((part) => part && part.length > 0).join(" · ");
}

export function AccountSessionList() {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const sessionsQuery = useQuery({
    queryKey: ["access", "current-admin-sessions"],
    queryFn: async () => (await adminSessionApi.list()).sessions,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["access", "current-admin-sessions"] });
  const revokeMutation = useMutation({
    mutationFn: (sessionId: string) => adminSessionApi.revoke({ sessionId }),
    onSuccess: async () => {
      toast.success(t("Session revoked"));
      await refresh();
    },
    onError: (error) => {
      toast.error(toErrorMessage(error, msg("Failed to revoke session")));
    },
  });
  const clearMutation = useMutation({
    mutationFn: async (sessionIds: readonly string[]) => {
      for (const sessionId of sessionIds) await adminSessionApi.revoke({ sessionId });
    },
    onSuccess: async () => {
      toast.success(t("Other sessions cleared."));
      await refresh();
    },
    onError: async (error) => {
      toast.error(toErrorMessage(error, msg("Failed to clear sessions.")));
      await refresh();
    },
  });

  const sessions = sessionsQuery.data ?? [];
  const otherSessionIds = sessions.filter((session) => !session.current).map((session) => session.id);
  const pending = revokeMutation.isPending || clearMutation.isPending;

  return (
    <div className="grid min-w-0 gap-2">
      <div className="grid min-w-0 gap-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <p className="min-w-0 flex-1 font-medium">{t("Sessions")}</p>
          <LabelIconTooltip label={t("Clear all sessions")}>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/10 dark:hover:text-destructive"
              aria-label={t("Clear all sessions")}
              disabled={pending || otherSessionIds.length === 0}
              onClick={() => {
                void confirm({
                  title: msg("Clear all other sessions?"),
                  description: msg("Every other device will be signed out and must sign in again. This session stays."),
                  confirmText: msg("Clear sessions"),
                  variant: "destructive",
                }).then((confirmed) => {
                  if (!confirmed) return;
                  return clearMutation.mutateAsync(otherSessionIds);
                }).catch(() => undefined);
              }}
            >
              <Trash2 />
            </Button>
          </LabelIconTooltip>
        </div>
        <p className="text-sm text-muted-foreground">
          {t("Devices signed in to this account. Clearing them signs out every device except this one.")}</p>
      </div>
      {sessionsQuery.isLoading && sessions.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading sessions...")}</p>
      ) : sessionsQuery.isError && sessions.length === 0 ? (
        <Alert variant="destructive">
          <AlertTitle>{t("Sessions could not be loaded")}</AlertTitle>
          <AlertDescription>
            {toErrorMessage(sessionsQuery.error, "Refresh the page and try again.")}
          </AlertDescription>
        </Alert>
      ) : sessions.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-center">
          <p className="text-sm text-muted-foreground">{t("No session records")}</p>
        </div>
      ) : (
        <div className="space-y-2">
          {sessions.map((session) => (
            <SessionCard
              key={session.id}
              session={session}
              pending={pending}
              onRevoke={() => {
                void confirm({
                  title: msg("Revoke this session?"),
                  description: t("{device} will be signed out and must sign in again.", { device: session.deviceName || "Unknown device" }),
                  confirmText: "Revoke session",
                  variant: "destructive",
                }).then((confirmed) => {
                  if (!confirmed) return;
                  return revokeMutation.mutateAsync(session.id);
                }).catch(() => undefined);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SessionCard({
  session,
  pending,
  onRevoke,
}: {
  session: AdminAuthenticationSession;
  pending: boolean;
  onRevoke: () => void;
}) {
  return (
    <Card className="gap-0 rounded-lg py-0">
      <CardHeader className="items-center px-2.5 py-2" style={{ gridTemplateRows: "auto", rowGap: 0 }}>
        <div className="min-w-0 self-center overflow-hidden">
          <CardTitle className="truncate text-sm">{session.deviceName || t("Unknown device")}</CardTitle>
          <CardDescription className="min-w-0 text-xs">
            <SummaryLine className="truncate">{sessionDetail(session)}</SummaryLine>
          </CardDescription>
        </div>
        {session.current ? null : (
          <CardAction className="row-span-1 flex self-center items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/10 dark:hover:text-destructive"
              aria-label={t("Revoke session")}
              disabled={pending}
              onClick={onRevoke}
            >
              <Trash2 />
            </Button>
          </CardAction>
        )}
      </CardHeader>
    </Card>
  );
}
