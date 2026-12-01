import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { adminSessionApi, type AgentCredential } from "@admin/api/modules/admin-session";
import { SERVICE_ORIGIN } from "@admin/api/http/origin";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { Button } from "@admin/common/ui/button";
import { Input } from "@admin/common/ui/input";
import {
  Card,
  CardAction,
  CardHeader,
  CardTitle,
} from "@admin/common/ui/card";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { copyTextToClipboard } from "@admin/common/utils/clipboard";
import { intlLocale, t, msg, T } from "@admin/common/i18n";

function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? t(error.message) : t(fallback);
}

function agentCredentialText(token: string) {
  const origin = SERVICE_ORIGIN.replace(/\/+$/, "");
  const docsUrl = new URL("/llms.txt", window.location.origin).href;
  return `SITENERA_ORIGIN=${origin}\nAGENT_TOKEN=${token}\nADMIN_DOCS_URL=${docsUrl}`;
}

function formatDateTime(value: string) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(intlLocale(), {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(parsed);
}

export function AgentCredentialPanel() {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const createLock = useRef(false);
  const [revealed, setRevealed] = useState<string>();
  const [remarkTarget, setRemarkTarget] = useState<AgentCredential>();
  const [remarkDraft, setRemarkDraft] = useState("");
  const credentialsQuery = useQuery({
    queryKey: ["admin", "agent-credentials"],
    queryFn: async () => (await adminSessionApi.listAgents()).credentials,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin", "agent-credentials"] });
  async function createToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (createLock.current) return;
    const form = event.currentTarget;
    const currentPassword = new FormData(form).get("currentPassword");
    if (typeof currentPassword !== "string" || !currentPassword) return;
    form.reset();
    createLock.current = true;
    setCreating(true);
    try {
      const issued = await adminSessionApi.createAgent({ name: "Agent", currentPassword });
      setVerifyOpen(false);
      setRevealed(agentCredentialText(issued.token));
      setOpen(true);
      toast.success(t("Agent token created."));
      void refresh();
    } catch (error) {
      toast.error(toErrorMessage(error, msg("Failed to create the agent token.")));
    } finally {
      createLock.current = false;
      setCreating(false);
    }
  }
  const updateMutation = useMutation({
    mutationFn: (input: Readonly<{ id: string; remark: string }>) => adminSessionApi.updateAgent(input),
    onSuccess: async (_credential, input) => {
      setRemarkTarget((current) => (current?.id === input.id ? undefined : current));
      toast.success(t("Agent remark saved."));
      await refresh();
    },
    onError: (error) => {
      toast.error(toErrorMessage(error, msg("Failed to save the agent remark.")));
    },
  });
  const deleteMutation = useMutation({
    mutationFn: (id: string) => adminSessionApi.deleteAgent({ id }),
    onSuccess: async () => {
      toast.success(t("Agent token deleted."));
      await refresh();
    },
    onError: (error) => {
      toast.error(toErrorMessage(error, msg("Failed to delete the agent token.")));
    },
  });

  const rows = credentialsQuery.data ?? [];

  async function copyToken() {
    if (!revealed) return;
    try {
      await copyTextToClipboard(revealed);
      toast.success(t("Address and token copied."));
    } catch (error) {
      toast.error(toErrorMessage(error, msg("Could not copy the token.")));
    }
  }

  function closeDialog() {
    setOpen(false);
    setRevealed(undefined);
  }

  function beginRemarkEdit(credential: AgentCredential) {
    setRemarkTarget(credential);
    setRemarkDraft(credential.remark);
  }

  function saveRemark() {
    if (!remarkTarget || updateMutation.isPending) return;
    const remark = remarkDraft.trim();
    if (remark === remarkTarget.remark) return;
    updateMutation.mutate({ id: remarkTarget.id, remark });
  }

  const remarkUnchanged = remarkDraft.trim() === (remarkTarget?.remark ?? "");

  return (
    <div className="grid min-w-0 gap-2">
      <div className="grid min-w-0 gap-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <p className="min-w-0 flex-1 font-medium">{t("Tokens")}</p>
          <LabelIconTooltip label={t("Create token")}>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              aria-label={t("Create token")}
              disabled={creating}
              onClick={() => setVerifyOpen(true)}
            >
              <Plus />
            </Button>
          </LabelIconTooltip>
        </div>
        <p className="text-sm text-muted-foreground">
          {t("Create a token for HTTP clients. The address and token are shown once and the token stays valid until you delete it.")}</p>
      </div>
      {credentialsQuery.isLoading && rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading tokens...")}</p>
      ) : credentialsQuery.isError && rows.length === 0 ? (
        <Alert variant="destructive">
          <AlertTitle>{t("Tokens could not be loaded")}</AlertTitle>
          <AlertDescription>
            {toErrorMessage(credentialsQuery.error, "Refresh the page and try again.")}
          </AlertDescription>
        </Alert>
      ) : rows.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-center">
          <p className="text-sm text-muted-foreground">{t("No agent tokens")}</p>
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((credential) => (
            <CredentialCard
              key={credential.id}
              credential={credential}
              pending={deleteMutation.isPending || updateMutation.isPending}
              onEdit={() => beginRemarkEdit(credential)}
              onDelete={() => {
                void confirm({
                  title: msg("Delete this token?"),
                  description: msg("HTTP clients using it will no longer be able to call admin routes."),
                  confirmText: "Delete token",
                  variant: "destructive",
                }).then((confirmed) => {
                  if (!confirmed) return;
                  return deleteMutation.mutateAsync(credential.id);
                }).catch(() => undefined);
              }}
            />
          ))}
        </div>
      )}
      <PageDialog
        agentClose={false}
        title={t("Create token")}
        description={t("Confirm your current password to create an Agent token.")}
        open={verifyOpen}
        onOpenChange={(next) => {
          if (!createLock.current) setVerifyOpen(next);
        }}
        footer={
          <>
            <Button type="button" variant="outline" disabled={creating} onClick={() => setVerifyOpen(false)}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" form="agent-token-form" disabled={creating}>
              {creating ? t("Creating...") : t("Create token")}
            </Button>
          </>
        }
      >
        <form id="agent-token-form" onSubmit={(event) => void createToken(event)}>
          <Input
            aria-label={t("Current password")}
            autoComplete="current-password"
            autoFocus
            disabled={creating}
            maxLength={256}
            name="currentPassword"
            required
            type="password"
          />
        </form>
      </PageDialog>
      <PageDialog
        agentClose={false}
        description={t("Copy the site address and token. They are shown only this once.")}
        footer={
          <>
            <Button onClick={closeDialog} type="button" variant="outline">
              {t("Close")}</Button>
            <Button onClick={() => void copyToken()} type="button">
              {t("Copy")}</Button>
          </>
        }
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setRevealed(undefined);
        }}
        open={open}
        title={t("Agent token")}
      >
        {revealed ? <p className="whitespace-pre-wrap break-all font-mono text-sm">{revealed}</p> : null}
      </PageDialog>
      <PageDialog
        agentClose={{ blocked: () => updateMutation.isPending ? "form_busy" : !remarkUnchanged ? "unsaved_form_draft" : undefined }}
        description={msg("Only shown in this console.")}
        footer={
          <>
            <Button
              disabled={updateMutation.isPending}
              onClick={() => setRemarkTarget(undefined)}
              type="button"
              variant="outline"
            >
              <T>Cancel</T>
            </Button>
            <Button
              disabled={updateMutation.isPending || remarkUnchanged}
              form="agent-remark-form"
              type="submit"
            >
              {updateMutation.isPending ? "Saving..." : "Save"}
            </Button>
          </>
        }
        onOpenChange={(next) => {
          if (!next) setRemarkTarget(undefined);
        }}
        open={remarkTarget !== undefined}
        title={msg("Edit remark")}
      >
        <form
          id="agent-remark-form"
          onSubmit={(event) => {
            event.preventDefault();
            saveRemark();
          }}
        >
          <Input
            aria-label={t("Remark")}
            autoFocus
            id="agent-remark"
            maxLength={200}
            onChange={(event) => setRemarkDraft(event.target.value)}
            placeholder={msg("What this token is for")}
            value={remarkDraft}
          />
        </form>
      </PageDialog>
    </div>
  );
}

function CredentialCard({
  credential,
  pending,
  onEdit,
  onDelete,
}: {
  credential: AgentCredential;
  pending: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <Card className="gap-0 rounded-lg py-0">
      <CardHeader className="items-center px-2.5 py-2" style={{ gridTemplateRows: "auto", rowGap: 0 }}>
        <div className="min-w-0 self-center overflow-hidden">
          <CardTitle className="truncate text-sm">{formatDateTime(credential.createdAt)}</CardTitle>
          <p
            className="mt-1 truncate text-sm text-muted-foreground"
            title={credential.remark || undefined}
          >
            {credential.remark ? credential.remark : t("No remark")}
          </p>
        </div>
        <CardAction className="row-span-1 flex self-center items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            aria-label={msg("Edit remark")}
            disabled={pending}
            onClick={onEdit}
          >
            <Pencil />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/10 dark:hover:text-destructive"
            aria-label={t("Delete token")}
            disabled={pending}
            onClick={onDelete}
          >
            <Trash2 />
          </Button>
        </CardAction>
      </CardHeader>
    </Card>
  );
}
