import type { ReactNode } from "react";

import { PageHeader } from "@admin/common/shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { EmailAccountForm } from "../components/email-account-form";
import { useEmailAccount } from "../use-email-account";
import { t, msg } from "@admin/common/i18n";

export default function EmailAccountPage({
  headerActions,
}: {
  headerActions: ReactNode;
}) {
  const { accountQuery, cloudflare, canUpdate, canTest, missing, invalid, formAccount, draft, needsPassword } = useEmailAccount();
  return (
    <div className="flex w-full min-w-0 flex-col gap-5">
      <PageHeader
        title={t("Email")}
        description={t("Email transport settings and test delivery.")}
      >
        {headerActions}
      </PageHeader>
      {accountQuery.isLoading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading email...")}</p>
      ) : accountQuery.isError && !accountQuery.data && !missing && !invalid ? (
        <Alert variant="destructive">
          <AlertTitle>{t("Email could not be loaded")}</AlertTitle>
          <AlertDescription>{t("Refresh the page and try again.")}</AlertDescription>
        </Alert>
      ) : cloudflare ? (
        <div className="mx-auto flex w-full max-w-[380px] flex-col gap-4">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">{t("Type")}</dt>
            <dd>Cloudflare Email Sending</dd>
            <dt className="text-muted-foreground">{t("From address")}</dt>
            <dd className="break-all">{cloudflare.from ?? t("Not configured")}</dd>
            <dt className="text-muted-foreground">{t("Status")}</dt>
            <dd>{cloudflare.configured ? t("Configured") : t("Not configured")}</dd>
          </dl>
          {!cloudflare.configured ? (
            <Alert>
              <AlertTitle>{t("Cloudflare Email Sending is not configured")}</AlertTitle>
              <AlertDescription>{t("Configure EMAIL and EMAIL_FROM in the Worker deployment.")}</AlertDescription>
            </Alert>
          ) : canTest ? (
            <EmailAccountForm testOnly />
          ) : null}
        </div>
      ) : (
        <div className="mx-auto flex w-full max-w-[380px] flex-col gap-4">
          <dl className="flex gap-4 text-sm">
            <dt className="text-muted-foreground">{t("Type")}</dt>
            <dd>SMTP</dd>
          </dl>
          {invalid ? (
            needsPassword ? (
              <Alert variant="destructive">
                <AlertTitle>{t("Authorization code is missing")}</AlertTitle>
                <AlertDescription>{t("Enter the authorization code to replace the saved account.")}</AlertDescription>
              </Alert>
            ) : (
              <Alert variant="destructive">
                <AlertTitle>{t("Saved account is invalid")}</AlertTitle>
                <AlertDescription>{t("Enter a valid SMTP account to replace it.")}</AlertDescription>
              </Alert>
            )
          ) : null}
          {formAccount && formAccount.visibility !== "private" ? (
            <Alert>
              <AlertTitle>{t("Account is not private")}</AlertTitle>
              <AlertDescription>{t("Save the account before sending. The saved copy is stored as private.")}</AlertDescription>
            </Alert>
          ) : null}
          <EmailAccountForm
            account={formAccount}
            defaults={draft}
            replacing={invalid}
            canUpdate={canUpdate}
            canTest={canTest}
            testBlockedMessage={
              formAccount?.visibility === "private"
                ? undefined
                : invalid
                  ? needsPassword
                    ? msg("Enter the authorization code before sending a test.")
                    : msg("Replace the saved account before sending a test.")
                  : formAccount
                    ? msg("Save the account before sending a test.")
                    : msg("Save an SMTP account before sending a test.")
            }
          />
        </div>
      )}
    </div>
  );
}
