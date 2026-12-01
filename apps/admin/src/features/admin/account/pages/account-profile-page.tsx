import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { PageHeader } from "@admin/common/shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { AccountEmailForm } from "../components/account-email-form";
import { AccountProfileForm } from "../components/account-profile-form";
import { AccountSecurityForm } from "../components/account-security-form";
import { AccountSessionList } from "../components/account-session-list";
import { profileApi } from "@admin/api/modules/profile";
import { t } from "@admin/common/i18n";

const tabTriggerClassName =
  "h-auto min-w-0 whitespace-normal px-1.5 py-1.5 text-center leading-snug sm:h-[calc(100%-1px)] sm:whitespace-nowrap sm:px-2 sm:py-1";

function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? t(error.message) : t(fallback);
}

export default function AccountProfilePage() {
  const profileQuery = useQuery({
    queryKey: ["access", "current-admin-profile"],
    queryFn: () => profileApi.read(),
  });
  const [changingEmail, setChangingEmail] = useState(false);
  const admin = profileQuery.data;

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title={t("My profile")}
        description={t("Account, name, email, password, and sessions.")}
      />
      {profileQuery.isLoading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading profile...")}</p>
      ) : !admin ? (
        <Alert variant="destructive">
          <AlertTitle>{t("Profile could not be loaded")}</AlertTitle>
          <AlertDescription>
            {toErrorMessage(profileQuery.error, "Refresh the page and try again.")}
          </AlertDescription>
        </Alert>
      ) : (
        changingEmail ? (
          <div className="mx-auto w-full max-w-[380px]">
            <AccountEmailForm
              key={admin.updatedAt}
              admin={admin}
              onReturn={() => setChangingEmail(false)}
            />
          </div>
        ) : (
          <Tabs defaultValue="profile" className="w-full min-w-0 items-center">
            <TabsList className="grid h-auto w-full min-w-0 max-w-full grid-cols-3 sm:inline-flex sm:w-fit sm:max-w-none">
              <TabsTrigger className={tabTriggerClassName} value="profile">{t("Profile")}</TabsTrigger>
              <TabsTrigger className={tabTriggerClassName} value="security">{t("Security")}</TabsTrigger>
              <TabsTrigger className={tabTriggerClassName} value="sessions">{t("Sessions")}</TabsTrigger>
            </TabsList>
            <TabsContent value="profile" className="w-full max-w-[380px] pt-6">
              <AccountProfileForm admin={admin} onChangeEmail={() => setChangingEmail(true)} />
            </TabsContent>
            <TabsContent value="security" className="w-full max-w-[380px] pt-6">
              <AccountSecurityForm />
            </TabsContent>
            <TabsContent value="sessions" className="w-full max-w-[380px] pt-6">
              <AccountSessionList />
            </TabsContent>
          </Tabs>
        )
      )}
    </div>
  );
}
