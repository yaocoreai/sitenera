import { readStorageAgentView } from "@admin/common/agent/views";
import { AccessPageGuard } from "@admin/common/access";
import { Tabs, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { useSearchParams } from "react-router";
import StorageFilesPage from "./storage-files-page";
import StorageOverviewPage from "./storage-overview-page";
import { t } from "@admin/common/i18n";

export default function StoragePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const view = readStorageAgentView(searchParams);
  const viewSwitcher = (
    <TabsList>
      <TabsTrigger value="overview">{t("Overview")}</TabsTrigger>
      <TabsTrigger value="files">{t("Files")}</TabsTrigger>
    </TabsList>
  );
  return (
    <AccessPageGuard nodeKey="internal-storage">
      <Tabs
        value={view}
        onValueChange={(next) => {
          const updated = new URLSearchParams(searchParams);
          if (next === "files") updated.set("view", "files");
          else updated.delete("view");
          setSearchParams(updated, { replace: true });
        }}
      >
        {view === "files" ? (
          <StorageFilesPage headerActions={viewSwitcher} />
        ) : (
          <StorageOverviewPage headerActions={viewSwitcher} />
        )}
      </Tabs>
    </AccessPageGuard>
  );
}
