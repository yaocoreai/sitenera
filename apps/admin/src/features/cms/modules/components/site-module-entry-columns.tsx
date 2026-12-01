import type { CmsEntry, CmsEntryQueryItem } from "@admin/api/modules/cms-entry";
import { Badge } from "@admin/common/ui/badge";
import { pageEntryTemplate } from "../lib/site-module";
import { t, useExactUiText } from "@admin/common/i18n";


export type SiteModuleEntryRow = CmsEntry;

export function siteModuleEntryTemplateText(
  templateKey: string | null | undefined,
  defaultTemplateKey: string | null | undefined,
  templateNames: Readonly<Record<string, string>> = {},
) {
  const key = pageEntryTemplate(templateKey, defaultTemplateKey);
  if (key === "—") return null;
  const label = templateNames[key]?.trim();
  return { text: label || key, mono: !label };
}

export function SiteModuleEntryIdentityCell({
  entry,
  defaultTemplateKey,
  templateNames,
}: {
  entry: Pick<CmsEntryQueryItem, "status" | "page" | "remark">;
  defaultTemplateKey?: string | null;
  templateNames?: Readonly<Record<string, string>>;
}) {
  const exact = useExactUiText();
  const remark = entry.remark?.trim() ?? "";
  const template = siteModuleEntryTemplateText(
    entry.page?.templateKey,
    defaultTemplateKey,
    templateNames,
  );
  const templateLabel = template ? (template.mono ? template.text : exact(template.text)) : "";
  return (
    <div className="min-w-0 space-y-1">
      {remark ? (
        <div className="truncate text-sm" title={remark}>
          {remark}
        </div>
      ) : (
        <span className="text-sm text-muted-foreground">—</span>
      )}
      <div className="flex min-w-0 flex-nowrap items-center gap-1">
        <Badge
          className="h-4 w-fit shrink-0 px-1.5 py-0 text-[10px] leading-none"
          variant={entry.status === "active" ? "default" : "secondary"}
        >
          {entry.status === "active" ? t("Active") : t("Inactive")}
        </Badge>
        {template ? (
          <span
            className={
              template.mono
                ? "truncate font-mono text-xs text-muted-foreground"
                : "truncate text-xs text-muted-foreground"
            }
            title={templateLabel}
          >
            {templateLabel}
          </span>
        ) : null}
      </div>
    </div>
  );
}
