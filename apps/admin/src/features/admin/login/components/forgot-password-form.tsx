import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { toast } from "sonner";

import { LoginMark } from "./login-mark";
import { Button } from "@admin/common/ui/button";
import { Input } from "@admin/common/ui/input";
import { PasswordInput } from "@admin/common/ui/password-input";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
} from "@admin/common/ui/popover";

import { profileApi } from "@admin/api/modules/profile";
import { verificationApi } from "@admin/api/modules/verification";
import { ADMIN_PASSWORD_SCENE } from "../lib/verification";
import { LoginVerification } from "./login-verification";
import { useAdminName } from "@admin/common/app/admin-name";
import { t, msg } from "@admin/common/i18n";

function isResetEmail(value: string) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export function ForgotPasswordForm({
  onBack,
}: Readonly<{
  onBack(): void;
}>) {
  const name = useAdminName();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [codeAccepted, setCodeAccepted] = useState(false);
  const [verificationOpen, setVerificationOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [retryUntil, setRetryUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const retrySeconds = Math.max(0, Math.ceil((retryUntil - now) / 1000));

  useEffect(() => {
    if (retryUntil <= Date.now()) return;
    const timer = window.setInterval(() => {
      const next = Date.now();
      setNow(next);
      if (next >= retryUntil) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retryUntil]);

  function requestCode() {
    const nextEmail = email.trim();
    if (!nextEmail) {
      setErrorMessage(msg("Enter your email."));
      setVerificationOpen(false);
      return;
    }
    if (!isResetEmail(nextEmail)) {
      setErrorMessage(msg("Enter a valid email address."));
      setVerificationOpen(false);
      return;
    }
    setErrorMessage("");
    setVerificationOpen(true);
  }

  function changeVerification(open: boolean) {
    if (open) {
      requestCode();
      return;
    }
    setVerificationOpen(false);
  }

  async function sendCode(verificationTicket: string) {
    const nextEmail = email.trim();
    setVerificationOpen(false);
    if (!isResetEmail(nextEmail)) {
      setErrorMessage(msg("Enter a valid email address."));
      return;
    }
    setIsSending(true);
    try {
      const issued = await profileApi.requestPasswordCode({
        email: nextEmail,
        verificationTicket,
      });
      setCodeAccepted(true);
      if (issued.challengeId) {
        setChallengeId(issued.challengeId);
        setRetryUntil(Date.now() + (issued.retryAfterSeconds ?? 0) * 1000);
        setNow(Date.now());
      } else {
        setChallengeId("");
      }
      toast.success(t("Verification code sent."));
    } catch (error) {
      const message =
        error instanceof Error ? error.message : msg("Verification code could not be sent.");
      setErrorMessage(message);
      toast.error(t(message));
    } finally {
      setIsSending(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextEmail = email.trim();
    const nextCode = code.trim();
    if (!nextEmail) return setErrorMessage(msg("Enter your email."));
    if (!/^\d{6}$/.test(nextCode)) return setErrorMessage(msg("Enter the 6-digit verification code."));
    if (!password) return setErrorMessage(msg("Enter a new password."));
    if (password !== confirmPassword) return setErrorMessage(msg("The passwords do not match."));
    if (!challengeId) {
      if (!codeAccepted) return setErrorMessage(msg("Send a verification code first."));
      toast.error(t("Password reset failed."));
      onBack();
      return;
    }
    setErrorMessage("");
    setIsSubmitting(true);
    try {
      const verified = await verificationApi.verify({
        challengeId,
        method: "email",
        code: nextCode,
      });
      await profileApi.resetPassword({
        email: nextEmail,
        verificationTicket: verified.ticket,
        password,
      });
      toast.success(t("Password updated."));
      onBack();
    } catch {
      toast.error(t("Password reset failed."));
      onBack();
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form className="flex flex-col gap-6 px-6" onSubmit={submit}>
      <div className="flex flex-col items-center gap-2">
        <LoginMark />
        <h1 className="text-2xl font-bold">{name}</h1>
        <p className="text-sm text-muted-foreground">{t("Reset your password")}</p>
      </div>
      <div className="grid gap-4">
        <label className="grid gap-2 text-sm font-medium" htmlFor="reset-email">
          {t("Email")}<Input
            id="reset-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => {
              const nextEmail = event.target.value;
              if (nextEmail.trim() !== email.trim()) {
                setChallengeId("");
                setCodeAccepted(false);
              }
              setEmail(nextEmail);
              setErrorMessage("");
            }}
          />
        </label>
        <div className="grid gap-2">
          <label className="text-sm font-medium" htmlFor="reset-code">
            {t("Email verification code")}</label>
          <div className="flex gap-2">
            <Input
              id="reset-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(event) => {
                setCode(event.target.value);
                setErrorMessage("");
              }}
            />
            <Popover open={verificationOpen} onOpenChange={changeVerification}>
              <PopoverAnchor asChild>
                <Button
                  type="button"
                  variant="outline"
                  className="shrink-0"
                  disabled={isSending || isSubmitting || retrySeconds > 0}
                  onClick={requestCode}
                >
                  {isSending ? <LoaderCircle className="size-4 animate-spin" /> : null}
                  {retrySeconds > 0 ? `${retrySeconds}s` : t("Send code")}
                </Button>
              </PopoverAnchor>
              <PopoverContent showArrow side="top" sideOffset={8} className="w-auto p-4">
                <PopoverHeader className="mb-4 gap-2">
                  <PopoverTitle>{t("Security verification")}</PopoverTitle>
                  <PopoverDescription>{t("Complete the puzzle to continue")}</PopoverDescription>
                </PopoverHeader>
                {verificationOpen ? (
                  <LoginVerification scene={ADMIN_PASSWORD_SCENE} onVerified={sendCode} />
                ) : null}
              </PopoverContent>
            </Popover>
          </div>
        </div>
        <label className="grid gap-2 text-sm font-medium" htmlFor="reset-password">
          {t("New password")}<PasswordInput
            id="reset-password"
            autoComplete="new-password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setErrorMessage("");
            }}
          />
        </label>
        <label className="grid gap-2 text-sm font-medium" htmlFor="reset-confirm">
          {t("Confirm password")}<PasswordInput
            id="reset-confirm"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) => {
              setConfirmPassword(event.target.value);
              setErrorMessage("");
            }}
          />
        </label>
        {errorMessage ? <p className="text-sm text-destructive">{t(errorMessage)}</p> : null}
        <div className="grid gap-3 pt-3">
          <Button type="submit" className="w-full" disabled={isSubmitting || isSending}>
            {isSubmitting ? <LoaderCircle className="size-4 animate-spin" /> : null}
            {t("Update password")}</Button>
          <button
            type="button"
            className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            onClick={onBack}
          >
            {t("Back to sign in")}</button>
        </div>
      </div>
    </form>
  );
}
