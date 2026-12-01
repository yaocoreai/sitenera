import { PageDialog } from "@admin/common/shell/page-dialog";
import { Button } from "@admin/common/ui/button";
import type { CmsSyncMode } from "@admin/api/modules/cms-sync";
import { t } from "@admin/common/i18n";

export type { CmsSyncMode };

export function ThemeSyncDialog({
  open,
  onOpenChange,
  onChoose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChoose: (mode: CmsSyncMode) => void;
}) {
  return (
    <PageDialog
      className="sm:max-w-lg"
      description={t("Apply the theme manifest to this site. Every theme is included, because each theme keeps its own template records.")}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} type="button" variant="outline">
            {t("Cancel")}</Button>
          <Button onClick={() => onChoose("add")} type="button" variant="default">
            {t("Add missing")}</Button>
          <Button onClick={() => onChoose("replace")} type="button" variant="destructive">
            {t("Replace all")}</Button>
        </>
      }
      onOpenChange={onOpenChange}
      open={open}
      title={t("Sync theme")}
    >
      <div className="grid gap-3 text-sm text-muted-foreground">
        <p>
          <span className="font-medium text-foreground">{t("Replace all")}</span> {t("removes modules and their content, fields, and template instances absent from the manifest. This includes custom template instances in the published theme and every draft. Pages in retained modules move to their module's default template if their template is removed.")}</p>
        <p>
          <span className="font-medium text-foreground">{t("Add missing")}</span> {t("does not delete anything. It adds modules, fields, default templates, and the home page that the manifest defines but this site does not have yet.")}</p>
      </div>
    </PageDialog>
  );
}
