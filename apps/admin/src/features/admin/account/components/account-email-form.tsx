import { t, msg } from "@admin/common/i18n";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { HttpError } from "@admin/api/http/error";
import type { AdminProfile } from "@admin/api/modules/profile";
import { Button } from "@admin/common/ui/button";
import { Input } from "@admin/common/ui/input";
import { Label } from "@admin/common/ui/label";
import { applyAdminSession, getSession } from "@admin/features/admin/login";
import {
  changeCurrentAdminEmail,
  sendAdminEmailCode,
  verifyAdminEmailCode,
} from "../lib/email-challenge";

function normalizeEmail(value: string | null | undefined) {
  return (value ?? "").trim().toLowerCase();
}

function isAccountEmail(value: string) {
  const email = normalizeEmail(value);
  return email.length > 0 && email.length <= 254 && z.email().safeParse(email).success;
}

function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? t(error.message) : t(fallback);
}

function retryAfterSeconds(error: unknown) {
  if (!(error instanceof HttpError) || !error.details || typeof error.details !== "object") return 0;
  const seconds = (error.details as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  return typeof seconds === "number" && seconds > 0 ? seconds : 0;
}

function isMissingChallenge(error: unknown) {
  return error instanceof HttpError && (error.status === 404 || error.code === "challenge_not_found");
}

type SentEmailCode = {
  email: string;
  challengeId: string;
};

function useEmailCodeSender() {
  const sent = useRef<SentEmailCode | null>(null);
  const requestId = useRef(0);
  const sendingRef = useRef(false);
  const [retryUntil, setRetryUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [isSending, setIsSending] = useState(false);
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

  useEffect(() => () => {
    requestId.current += 1;
  }, []);

  async function send(email: string) {
    const next = normalizeEmail(email);
    if (!isAccountEmail(next) || sendingRef.current) return;
    sendingRef.current = true;
    const id = requestId.current + 1;
    requestId.current = id;
    let challengeId = sent.current?.email === next ? sent.current.challengeId : undefined;
    setIsSending(true);
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (id !== requestId.current) return;
        try {
          const issued = await sendAdminEmailCode({
            email: next,
            operationId: crypto.randomUUID(),
            challengeId,
          });
          if (id !== requestId.current) return;
          sent.current = { email: next, challengeId: issued.challengeId };
          setRetryUntil(Date.now() + issued.retryAfterSeconds * 1000);
          setNow(Date.now());
          toast.success(t("Verification code sent"), { description: issued.emailMasked });
          return;
        } catch (error) {
          if (id !== requestId.current) return;
          if (attempt === 0 && challengeId && isMissingChallenge(error)) {
            challengeId = undefined;
            sent.current = null;
            continue;
          }
          const wait = retryAfterSeconds(error);
          if (wait > 0) {
            setRetryUntil(Date.now() + wait * 1000);
            setNow(Date.now());
          }
          toast.error(toErrorMessage(error, msg("Verification code could not be sent.")));
          return;
        }
      }
    } finally {
      if (id === requestId.current) {
        sendingRef.current = false;
        setIsSending(false);
      }
    }
  }

  function clear() {
    requestId.current += 1;
    sendingRef.current = false;
    sent.current = null;
    setRetryUntil(0);
    setIsSending(false);
  }

  function challengeFor(email: string) {
    const next = normalizeEmail(email);
    return sent.current?.email === next ? sent.current.challengeId : undefined;
  }

  return { retrySeconds, isSending, send, clear, challengeFor };
}

function CodeField({
  id,
  label,
  value,
  onChange,
  onSend,
  sendDisabled,
  retrySeconds,
  isSending,
}: {
  id: string;
  label: string;
  value: string;
  onChange(value: string): void;
  onSend(): void;
  sendDisabled: boolean;
  retrySeconds: number;
  isSending: boolean;
}) {
  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={id}>{t(label)}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={value}
          onChange={(event) => onChange(event.target.value.replace(/\D/g, "").slice(0, 6))}
        />
        <Button
          type="button"
          variant="outline"
          className="shrink-0"
          disabled={sendDisabled || isSending || retrySeconds > 0}
          onClick={onSend}
        >
          {retrySeconds > 0 ? `${retrySeconds}s` : t("Send code")}
        </Button>
      </div>
    </div>
  );
}

type EmailStep = "current" | "next";

function EmailSteps({
  step,
  onBack,
}: {
  step: EmailStep;
  onBack(): void;
}) {
  const steps = [
    { value: "current" as const, label: "Current email" },
    { value: "next" as const, label: "New email" },
  ];
  const currentIndex = step === "current" ? 0 : 1;

  return (
    <div className="grid w-full grid-cols-2 py-2">
      {steps.map((item, index) => {
        const isActive = index === currentIndex;
        const isCompleted = currentIndex > index;
        const isReached = currentIndex >= index;
        return (
          <button
            key={item.value}
            type="button"
            disabled={!isCompleted}
            onClick={onBack}
            className="flex min-w-0 flex-col items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-default"
          >
            <span className="flex w-full items-center">
              <span className={`h-[2px] flex-1 ${index === 0 ? "bg-transparent" : isReached ? "bg-primary" : "bg-muted"}`} />
              <span
                className={`flex size-8 shrink-0 items-center justify-center rounded-full border-2 text-sm font-semibold ${
                  isActive || isCompleted
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-muted bg-background text-muted-foreground"
                }`}
              >
                {index + 1}
              </span>
              <span
                className={`h-[2px] flex-1 ${
                  index === steps.length - 1 ? "bg-transparent" : isCompleted ? "bg-primary" : "bg-muted"
                }`}
              />
            </span>
            <span className={`px-1 text-center text-xs font-medium ${isActive || isCompleted ? "text-foreground" : "text-muted-foreground"}`}>
              {t(item.label)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

type AccountEmailFormProps = {
  admin: AdminProfile;
  onReturn(): void;
};

export function AccountEmailForm({ admin, onReturn }: AccountEmailFormProps) {
  const queryClient = useQueryClient();
  const currentEmail = normalizeEmail(admin.email);
  const [step, setStep] = useState<EmailStep>(currentEmail ? "current" : "next");
  const [nextEmail, setNextEmail] = useState("");
  const [currentCode, setCurrentCode] = useState("");
  const [nextCode, setNextCode] = useState("");
  const [currentTicket, setCurrentTicket] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const currentSender = useEmailCodeSender();
  const nextSender = useEmailCodeSender();
  const submitLock = useRef(false);
  const nextAddress = normalizeEmail(nextEmail);
  const canSendNext = isAccountEmail(nextAddress) && nextAddress !== currentEmail;
  const nextEmailHint = isAccountEmail(nextAddress) && nextAddress === currentEmail
    ? msg("Enter a different email address.")
    : "";

  async function continueToNext() {
    if (submitLock.current) return;
    if (!currentEmail) {
      setStep("next");
      return;
    }
    if (!/^\d{6}$/.test(currentCode)) {
      setErrorMessage(msg("Enter the current email verification code."));
      return;
    }
    const challengeId = currentSender.challengeFor(currentEmail);
    if (!challengeId) {
      setErrorMessage(msg("Send a code to the current email first."));
      return;
    }
    submitLock.current = true;
    setIsVerifying(true);
    try {
      const ticket = await verifyAdminEmailCode(challengeId, currentCode);
      setCurrentTicket(ticket);
      setErrorMessage("");
      setStep("next");
    } catch (error) {
      const message = toErrorMessage(error, msg("Current email could not be verified."));
      setErrorMessage(message);
      toast.error(message);
    } finally {
      submitLock.current = false;
      setIsVerifying(false);
    }
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!canSendNext) throw new Error(msg("Enter a different email address."));
      if (currentEmail && !currentTicket) throw new Error(msg("Verify the current email first."));
      if (!currentEmail && !currentPassword) throw new Error(msg("Enter your current password."));
      if (!/^\d{6}$/.test(nextCode)) throw new Error(msg("Enter the new email verification code."));
      const nextChallengeId = nextSender.challengeFor(nextAddress);
      if (!nextChallengeId) throw new Error(msg("Send a code to the new email first."));
      const verificationTicket = await verifyAdminEmailCode(nextChallengeId, nextCode);
      try {
        return await changeCurrentAdminEmail({
          email: nextAddress,
          verificationTicket,
          ...(currentTicket ? { currentVerificationTicket: currentTicket } : {}),
          ...(!currentEmail ? { currentPassword } : {}),
        });
      } catch (error) {
        if (currentEmail && error instanceof HttpError && error.code === "challenge_invalid") {
          setCurrentTicket("");
          setStep("current");
        }
        throw error;
      }
    },
    onSuccess: async () => {
      setCurrentPassword("");
      toast.success(t("Email updated"));
      await queryClient.invalidateQueries({ queryKey: ["access", "current-admin-profile"] });
      applyAdminSession(await getSession());
      onReturn();
    },
    onError: (error) => {
      const message = toErrorMessage(error, msg("Failed to update email"));
      setErrorMessage(message);
      toast.error(message);
    },
  });

  return (
    <form
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (submitLock.current) return;
        setErrorMessage("");
        if (step === "current") {
          void continueToNext();
          return;
        }
        submitLock.current = true;
        void saveMutation.mutateAsync().catch(() => undefined).finally(() => {
          submitLock.current = false;
        });
      }}
    >
      {currentEmail ? (
        <EmailSteps
          step={step}
          onBack={() => {
            setErrorMessage("");
            setStep("current");
          }}
        />
      ) : null}
      {step === "current" ? (
        <>
          <div className="grid min-w-0 gap-2">
            <Label>{t("Current email")}</Label>
            <div className="flex min-h-9 min-w-0 items-center break-all py-1 text-sm text-foreground">{currentEmail}</div>
          </div>
          <CodeField
            id="current-email-code"
            label={t("Verification code")}
            value={currentCode}
            onChange={(value) => {
              setCurrentCode(value);
              setCurrentTicket("");
              setErrorMessage("");
            }}
            onSend={() => void currentSender.send(currentEmail)}
            sendDisabled={isVerifying || saveMutation.isPending}
            retrySeconds={currentSender.retrySeconds}
            isSending={currentSender.isSending}
          />
        </>
      ) : (
        <>
          {currentEmail ? null : (
            <div className="grid min-w-0 gap-2">
              <Label htmlFor="email-current-password">{t("Current password")}</Label>
              <Input
                id="email-current-password"
                type="password"
                autoComplete="current-password"
                disabled={saveMutation.isPending}
                maxLength={256}
                required
                value={currentPassword}
                onChange={(event) => {
                  setCurrentPassword(event.target.value);
                  setErrorMessage("");
                }}
              />
            </div>
          )}
          <div className="grid min-w-0 gap-2">
            <Label htmlFor="new-email">{t("New email")}</Label>
            <Input
              id="new-email"
              type="email"
              autoComplete="email"
              placeholder="name@example.com"
              value={nextEmail}
              disabled={saveMutation.isPending}
              onChange={(event) => {
                const value = event.target.value;
                if (normalizeEmail(value) !== nextAddress) {
                  nextSender.clear();
                  setNextCode("");
                }
                setNextEmail(value);
                setErrorMessage("");
              }}
            />
          </div>
          <CodeField
            id="new-email-code"
            label={t("Verification code")}
            value={nextCode}
            onChange={(value) => {
              setNextCode(value);
              setErrorMessage("");
            }}
            onSend={() => void nextSender.send(nextAddress)}
            sendDisabled={!canSendNext || saveMutation.isPending}
            retrySeconds={nextSender.retrySeconds}
            isSending={nextSender.isSending}
          />
        </>
      )}
      {errorMessage ? (
        <p className="text-sm text-destructive">{t(errorMessage)}</p>
      ) : step === "next" && nextEmailHint ? (
        <p className="text-sm text-destructive">{t(nextEmailHint)}</p>
      ) : null}
      <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
        <Button
          type="button"
          variant="outline"
          size="lg"
          disabled={isVerifying || saveMutation.isPending}
          onClick={onReturn}
        >
          {t("Return")}</Button>
        <Button type="submit" size="lg" disabled={isVerifying || saveMutation.isPending || (step === "next" && !canSendNext)}>
          {step === "current"
            ? isVerifying ? t("Verifying...") : t("Continue")
            : saveMutation.isPending ? t("Saving...") : t("Save email")}
        </Button>
      </div>
    </form>
  );
}
