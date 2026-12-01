import { readQueueAgentView } from "@admin/common/agent/views";
import { AccessPageGuard } from "@admin/common/access";
import { Tabs, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { useSearchParams } from "react-router";
import QueueExecutionsPage from "./queue-executions-page";
import QueueOverviewPage from "./queue-overview-page";
import { t } from "@admin/common/i18n";

export default function QueuePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const view = readQueueAgentView(searchParams);
  const viewSwitcher = (
    <TabsList>
      <TabsTrigger value="overview">{t("Overview")}</TabsTrigger>
      <TabsTrigger value="executions">{t("Executions")}</TabsTrigger>
    </TabsList>
  );
  return (
    <AccessPageGuard nodeKey="internal-queue">
      <Tabs
        value={view}
        onValueChange={(next) => {
          const updated = new URLSearchParams(searchParams);
          if (next === "executions") updated.set("view", "executions");
          else updated.delete("view");
          setSearchParams(updated, { replace: true });
        }}
      >
        {view === "executions" ? (
          <QueueExecutionsPage headerActions={viewSwitcher} />
        ) : (
          <QueueOverviewPage headerActions={viewSwitcher} />
        )}
      </Tabs>
    </AccessPageGuard>
  );
}
