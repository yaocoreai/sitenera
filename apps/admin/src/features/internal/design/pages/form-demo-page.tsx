import { PageHeader } from "@admin/common/shell/page-header";
import { FormDemo } from "../components/form-demo";
import { t } from "@admin/common/i18n";


export default function FormDemoPage() {
  return (
    <div className="flex h-full flex-col gap-6">
      <PageHeader
        title={t("AppForm configuration demo")}
        description={t("Each builtin AppForm control, grouped by kind, including Markdown and Mermaid UML previews, plus the Storage file selector.")}
      />
      <FormDemo />
    </div>
  );
}
