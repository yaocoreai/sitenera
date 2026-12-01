import { PageHeader } from "@admin/common/shell/page-header";
import { DataDemo } from "../components/data-demo";
import { t } from "@admin/common/i18n";


export default function DataDemoPage() {
  return (
    <div className="flex h-full flex-col gap-6">
      <PageHeader
        title={t("AppDataView composition demo")}
        description={t("Filters, toolbar, batch actions, table states, and pagination over local mock data.")}
      />
      <DataDemo />
    </div>
  );
}
