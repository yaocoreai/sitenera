import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { HttpError } from "@admin/api/http/error";
import { aiApi } from "@admin/api/modules/ai";
import { t } from "@admin/common/i18n";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { Button } from "@admin/common/ui/button";
import { Input } from "@admin/common/ui/input";
import { Textarea } from "@admin/common/ui/textarea";
import { userContentLimit, type UserInteraction } from "./user-interaction";

export function UserInteractionDialog({ request, cancel, complete }: {
  request: UserInteraction;
  cancel: (id: string) => void;
  complete: (id: string, content?: string) => void;
}) {
  const id = useId();
  const busy = useRef(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState("");
  const password = request.kind === "verify_password";
  const text = request.kind === "text";
  const expireIfDue = useCallback(() => {
    if (Date.now() < request.expiresAt) return false;
    cancel(request.id);
    return true;
  }, [cancel, request]);
  useEffect(() => {
    expireIfDue();
    document.addEventListener("visibilitychange", expireIfDue);
    window.addEventListener("pageshow", expireIfDue);
    return () => {
      document.removeEventListener("visibilitychange", expireIfDue);
      window.removeEventListener("pageshow", expireIfDue);
    };
  }, [expireIfDue]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.signal.aborted || expireIfDue() || busy.current) return;
    const form = event.currentTarget;
    const value = new FormData(form).get("value");
    if (!password) {
      if (text && (typeof value !== "string" || !value.trim())) { setError(t("Enter the content to submit.")); return; }
      complete(request.id, typeof value === "string" ? value : undefined);
      return;
    }
    form.reset();
    if (typeof value !== "string" || !value) return;
    busy.current = true;
    setVerifying(true);
    setError("");
    try {
      if ((await aiApi.verifyAssistantCurrentPassword(value, request.signal)).verified && !request.signal.aborted) {
        complete(request.id);
      }
    } catch (reason) {
      if (request.signal.aborted) return;
      const code = reason instanceof HttpError ? reason.code : undefined;
      setError(code === "admin_current_password_invalid" ? t("The current password is incorrect.")
        : code === "admin_password_check_rate_limited" ? t("Wait a moment before trying again.")
        : t("Password verification failed. Try again."));
    } finally {
      busy.current = false;
      if (!request.signal.aborted) setVerifying(false);
    }
  }
  return (
    <PageDialog
      open
      onOpenChange={(open) => { if (!open) cancel(request.id); }}
      title={password ? t("Verify current password") : text ? t("Submit content to the Agent") : t("Confirm Agent request")}
      description={password ? t("Enter the password for the current administrator account. The Agent receives only the verification result.") : request.message}
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => cancel(request.id)}>{t("Cancel")}</Button>
          <Button type="submit" form={id} disabled={verifying}>
            {verifying ? t("Verifying...") : password ? t("Verify") : text ? t("Submit") : t("Confirm")}
          </Button>
        </>
      }
    >
      <form id={id} className="space-y-2" onSubmit={(event) => void submit(event)}>
        {password && <Input name="value" type="password" autoComplete="current-password" autoFocus required maxLength={256}
          disabled={verifying} aria-label={t("Current password")} />}
        {text && <Textarea name="value" autoComplete="off" autoFocus required maxLength={userContentLimit}
          aria-label={t("Content to submit")} />}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </form>
    </PageDialog>
  );
}
