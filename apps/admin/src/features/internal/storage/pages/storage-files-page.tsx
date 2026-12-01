import type { ReactNode } from "react";

import { PageHeader } from "@admin/common/shell/page-header";
import { StorageBrowser } from "../components/storage-browser";
import { t } from "@admin/common/i18n";


export default function StorageFilesPage({
  headerActions,
}: {
  headerActions: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-5 pb-4">
      <PageHeader
        title={t("Storage files")}
        description={t("Browse and manage Catalog files across public and site mounts.")}
      >
        {headerActions}
      </PageHeader>
      <StorageBrowser mode="manage" allowManage />
    </div>
  );
}
