import { readScheduleAgentView } from "@admin/common/agent/views";
import { AccessPageGuard } from "@admin/common/access";
import { Tabs, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { useSearchParams } from "react-router";
import ScheduleOverviewPage from "./schedule-overview-page";
import ScheduleRunsPage from "./schedule-runs-page";
import { t } from "@admin/common/i18n";

export default function SchedulePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const view = readScheduleAgentView(searchParams);
  const viewSwitcher = (
    <TabsList>
      <TabsTrigger value="overview">{t("Overview")}</TabsTrigger>
      <TabsTrigger value="runs">{t("Runs")}</TabsTrigger>
    </TabsList>
  );
  return (
    <AccessPageGuard nodeKey="internal-schedule">
      <Tabs
        value={view}
        onValueChange={(next) => {
          const updated = new URLSearchParams(searchParams);
          if (next === "runs") updated.set("view", "runs");
          else updated.delete("view");
          setSearchParams(updated, { replace: true });
        }}
      >
        {view === "runs" ? (
          <ScheduleRunsPage headerActions={viewSwitcher} />
        ) : (
          <ScheduleOverviewPage headerActions={viewSwitcher} />
        )}
      </Tabs>
    </AccessPageGuard>
  );
}
