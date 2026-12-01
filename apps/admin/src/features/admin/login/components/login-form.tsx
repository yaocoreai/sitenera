import { useMemo, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { useRouter, useSearchParams } from "@admin/common/navigation";
import {
  DEFAULT_AUTH_REDIRECT,
  resolveSafeRedirectTarget,
} from "@admin/common/auth/route";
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
import { useAuth } from "../hooks/use-auth";
import { LoginVerification } from "./login-verification";
import { useAdminName } from "@admin/common/app/admin-name";
import { t, msg } from "@admin/common/i18n";

export function LoginForm({
  onForgotPassword,
}: Readonly<{
  onForgotPassword(): void;
}>) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { signIn } = useAuth();
  const name = useAdminName();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [verificationOpen, setVerificationOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const redirectTarget = useMemo(
    () =>
      resolveSafeRedirectTarget(
        searchParams.get("redirect"),
        DEFAULT_AUTH_REDIRECT,
      ),
    [searchParams],
  );
  async function signInWithVerification(verificationTicket: string) {
    setVerificationOpen(false);
    setIsSubmitting(true);
    try {
      await signIn({
        identifier: identifier.trim(),
        password,
        verificationTicket,
      });
      router.replace(redirectTarget);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : msg("Sign-in failed.");
      setErrorMessage(message);
      toast.error(t(message));
    } finally {
      setIsSubmitting(false);
    }
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!identifier.trim() || !password)
      return setErrorMessage(msg("Enter your account and password."));
    setErrorMessage("");
    setVerificationOpen(true);
  }

  return (
    <form className="flex flex-col gap-6 px-6" onSubmit={submit}>
      <div className="flex flex-col items-center gap-2">
        <LoginMark />
        <h1 className="text-2xl font-bold">{name}</h1>
        <p className="text-sm text-muted-foreground">{t("Administrator sign in")}</p>
      </div>
      <div className="grid gap-4">
        <label className="grid gap-2 text-sm font-medium" htmlFor="identifier">
          {t("Account")}<Input
            id="identifier"
            autoComplete="username"
            value={identifier}
            onChange={(event) => setIdentifier(event.target.value)}
          />
        </label>
        <label className="grid gap-2 text-sm font-medium" htmlFor="password">
          {t("Password")}<PasswordInput
            id="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {errorMessage ? (
          <p className="text-sm text-destructive">{t(errorMessage)}</p>
        ) : null}
        <div className="pt-3 w-full">
          <Popover
            open={verificationOpen}
            onOpenChange={setVerificationOpen}
          >
            <PopoverAnchor asChild>
              <Button type="submit" className="w-full" disabled={isSubmitting}>
                {isSubmitting ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : null}
                {t("Sign in")}</Button>
            </PopoverAnchor>
            <PopoverContent
              showArrow
              side="top"
              sideOffset={8}
              className="w-auto p-4"
            >
              <PopoverHeader className="mb-4 gap-2">
                <PopoverTitle>{t("Security verification")}</PopoverTitle>
                <PopoverDescription>
                  {t("Complete the puzzle to continue")}</PopoverDescription>
              </PopoverHeader>
              {verificationOpen ? (
                <LoginVerification onVerified={signInWithVerification} />
              ) : null}
            </PopoverContent>
          </Popover>
          <button
            type="button"
            className="mt-3 w-full text-center text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            onClick={onForgotPassword}
          >
            {t("Forgot password?")}</button>
        </div>
      </div>
    </form>
  );
}
