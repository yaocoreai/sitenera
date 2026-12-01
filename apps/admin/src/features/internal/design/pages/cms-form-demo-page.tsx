import { PageHeader } from "@admin/common/shell/page-header";
import { CmsFormDemo } from "../components/cms-form-demo";
import { t } from "@admin/common/i18n";


export default function CmsFormDemoPage() {
  return (
    <div className="flex h-full flex-col gap-6">
      <PageHeader
        title={t("CMS form field demo")}
        description={t("CMS field types for columns, content, and filters, including Markdown, Mermaid diagrams, and inline theme field expressions.")}
      />
      <CmsFormDemo />
    </div>
  );
}
