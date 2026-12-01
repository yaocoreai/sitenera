import { readEventAgentView } from "@admin/common/agent/views";
import { AccessPageGuard } from "@admin/common/access";
import { Tabs, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { useSearchParams } from "react-router";
import EventDeliveriesPage from "./event-deliveries-page";
import EventOverviewPage from "./event-overview-page";
import { t } from "@admin/common/i18n";

export default function EventPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const view = readEventAgentView(searchParams);
  const viewSwitcher = (
    <TabsList>
      <TabsTrigger value="overview">{t("Overview")}</TabsTrigger>
      <TabsTrigger value="deliveries">{t("Deliveries")}</TabsTrigger>
    </TabsList>
  );
  return (
    <AccessPageGuard nodeKey="internal-event">
      <Tabs
        value={view}
        onValueChange={(next) => {
          const updated = new URLSearchParams(searchParams);
          if (next === "deliveries") updated.set("view", "deliveries");
          else updated.delete("view");
          setSearchParams(updated, { replace: true });
        }}
      >
        {view === "deliveries" ? (
          <EventDeliveriesPage headerActions={viewSwitcher} />
        ) : (
          <EventOverviewPage headerActions={viewSwitcher} />
        )}
      </Tabs>
    </AccessPageGuard>
  );
}
