import { readEmailAgentView } from "@admin/common/agent/views";
import { useEffect } from "react";
import { useSearchParams } from "react-router";

import { AccessPageGuard } from "@admin/common/access";
import { Tabs, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { EMAIL_MENU_NODE_KEY } from "../lib/email";
import EmailAccountPage from "./email-account-page";
import EmailOverviewPage from "./email-overview-page";
import { t } from "@admin/common/i18n";

export default function EmailPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get("view");
  const view = readEmailAgentView(searchParams);
  useEffect(() => {
    if (requested !== "test") return;
    const updated = new URLSearchParams(searchParams);
    updated.set("view", "account");
    setSearchParams(updated, { replace: true });
  }, [requested, searchParams, setSearchParams]);
  const viewSwitcher = (
    <TabsList>
      <TabsTrigger value="overview">{t("Overview")}</TabsTrigger>
      <TabsTrigger value="account">{t("Account")}</TabsTrigger>
    </TabsList>
  );
  return (
    <AccessPageGuard nodeKey={EMAIL_MENU_NODE_KEY}>
      <Tabs
        value={view}
        onValueChange={(next) => {
          const updated = new URLSearchParams(searchParams);
          if (next === "account") updated.set("view", "account");
          else updated.delete("view");
          setSearchParams(updated, { replace: true });
        }}
      >
        {view === "account" ? (
          <EmailAccountPage headerActions={viewSwitcher} />
        ) : (
          <EmailOverviewPage headerActions={viewSwitcher} />
        )}
      </Tabs>
    </AccessPageGuard>
  );
}
