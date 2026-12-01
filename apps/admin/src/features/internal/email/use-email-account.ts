import { useQuery } from "@tanstack/react-query";

import { HttpError } from "@admin/api/http/error";
import { emailApi } from "@admin/api/modules/email";
import { useAccess } from "@admin/common/access";
import { emailAccountQueryKey } from "./email-state";
import {
  EMAIL_TEST_ACTION,
  EMAIL_UPDATE_ACTION,
  draftNeedsPassword,
  emailAccountDraft,
} from "./lib/email";

function isMissingAccount(error: unknown) {
  return error instanceof HttpError && error.status === 404;
}

function isInvalidAccount(error: unknown) {
  return error instanceof HttpError && error.code === "email_account_invalid";
}

export function useEmailAccount() {
  const { canAccessAction } = useAccess();
  const accountQuery = useQuery({
    queryKey: emailAccountQueryKey,
    queryFn: () => emailApi.read(),
    retry: (failureCount, error) =>
      !isMissingAccount(error) && !isInvalidAccount(error) && failureCount < 1,
  });
  const missing = isMissingAccount(accountQuery.error);
  const invalid = isInvalidAccount(accountQuery.error);
  const draft = invalid ? emailAccountDraft(accountQuery.error) : undefined;
  const account = accountQuery.data;
  const cloudflare = account?.type === "cloudflare" ? account : undefined;
  return {
    accountQuery,
    cloudflare,
    canUpdate: canAccessAction(EMAIL_UPDATE_ACTION).allowed,
    canTest: canAccessAction(EMAIL_TEST_ACTION).allowed,
    missing,
    invalid,
    formAccount: missing || invalid || account?.type === "cloudflare" ? undefined : account,
    draft,
    needsPassword: draftNeedsPassword(draft),
  };
}
