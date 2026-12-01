import { PageHeader } from "@admin/common/shell/page-header";
import { TableDemo } from "../components/table-demo";
import { t } from "@admin/common/i18n";


export default function TableDemoPage() {
  return (
    <div className="flex h-full flex-col gap-6">
      <PageHeader
        title={t("AppTable capability demo")}
        description={t("Sorting, pinning, selection, reorder, expandable rows, lazy trees, and surface states.")}
      />
      <TableDemo />
    </div>
  );
}
