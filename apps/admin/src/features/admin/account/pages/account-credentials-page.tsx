import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";

import { profileApi } from "@admin/api/modules/profile";
import { readCredentialsAgentView } from "@admin/common/agent/views";
import { PageHeader } from "@admin/common/shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { AccountOpsAccessSwitch } from "../components/account-ops-access-switch";
import { AgentCredentialPanel } from "../components/agent-credential-panel";
import { t, useT } from "@admin/common/i18n";

const tabTriggerClassName =
  "h-auto min-w-0 whitespace-normal px-1.5 py-1.5 text-center leading-snug sm:h-[calc(100%-1px)] sm:whitespace-nowrap sm:px-2 sm:py-1";

function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? t(error.message) : t(fallback);
}

function OpsAccessPanel() {
  const profileQuery = useQuery({
    queryKey: ["access", "current-admin-profile"],
    queryFn: () => profileApi.read(),
  });
  const admin = profileQuery.data;

  if (profileQuery.isLoading) {
    return <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading OPS access...")}</p>;
  }
  if (!admin) {
    return (
      <Alert variant="destructive">
        <AlertTitle>{t("OPS access could not be loaded")}</AlertTitle>
        <AlertDescription>
          {toErrorMessage(profileQuery.error, "Refresh the page and try again.")}
        </AlertDescription>
      </Alert>
    );
  }
  return <AccountOpsAccessSwitch enabled={admin.opsAccess} hint={admin.opsKeyHint} />;
}

export default function AccountCredentialsPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const tab = readCredentialsAgentView(params);

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title={t("Credentials")}
        description={t("Agent tokens and OPS access for this site.")}
      />
      <Tabs
        value={tab}
        onValueChange={(value) => {
          setParams(value === "ops" ? { tab: "ops" } : {}, { replace: true });
        }}
        className="w-full min-w-0 items-center"
      >
        <TabsList className="grid h-auto w-full min-w-0 max-w-full grid-cols-2 sm:inline-flex sm:w-fit sm:max-w-none">
          <TabsTrigger className={tabTriggerClassName} value="agent">{t("Agent")}</TabsTrigger>
          <TabsTrigger className={tabTriggerClassName} value="ops">{t("OPS")}</TabsTrigger>
        </TabsList>
        <TabsContent value="agent" className="w-full max-w-[380px] pt-6">
          <AgentCredentialPanel />
        </TabsContent>
        <TabsContent value="ops" className="w-full max-w-[380px] pt-6">
          <OpsAccessPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}
