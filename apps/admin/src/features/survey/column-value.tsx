import type { ReactNode } from "react";
import { ClipboardList } from "lucide-react";

import type { ColumnValueRegistry, ColumnValueRendererProps } from "@admin/common/data/column-value";
import { ObjectSummaryMedia } from "@admin/common/form/object/object-summary-media";

function surveyReferences(value: unknown) {
  const items = Array.isArray(value) ? value : value == null ? [] : [value];
  return items.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    if (record.reference !== "survey" || typeof record.id !== "string" || !record.id) return [];
    const display = typeof record.display === "string" && record.display.trim() ? record.display.trim() : undefined;
    return [{ id: record.id, ...(display ? { display } : {}) }];
  });
}

function SurveyColumnValue({ value, labels, previews }: ColumnValueRendererProps) {
  const forms = surveyReferences(value);
  const first = forms[0];
  if (!first) return <span className="text-sm text-muted-foreground">—</span>;
  const key = `survey:${first.id}`;
  const preview = previewRecord(previews?.get(key));
  const title = preview?.title || labels?.get(key) || first.display || first.id;
  const extra = forms.length - 1;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="min-w-0">
        <SurveyColumnRow title={title} detail={preview?.detail} icon={<ClipboardList className="size-4" />} />
      </div>
      {extra > 0 ? <span className="shrink-0 text-xs text-muted-foreground">+{extra}</span> : null}
    </div>
  );
}

function SurveyColumnRow({ title, detail, icon }: { title: string; detail?: string; icon: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <ObjectSummaryMedia icon={icon} fallbackAlt={title} />
      <div className="min-w-0">
        <div className="truncate text-sm" title={title}>{title}</div>
        {detail ? (
          <div className="truncate font-mono text-[10px] leading-none text-muted-foreground" title={detail}>
            {detail}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function previewRecord(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const title = typeof record.title === "string" && record.title.trim() ? record.title : undefined;
  const detail = typeof record.detail === "string" && record.detail.trim() ? record.detail : undefined;
  if (!title && !detail) return undefined;
  return { ...(title ? { title } : {}), ...(detail ? { detail } : {}) };
}

const surveyColumnValue: ColumnValueRegistry[string] = (props) => <SurveyColumnValue {...props} />;

export const surveyColumnValues = {
  survey: surveyColumnValue,
  surveys: surveyColumnValue,
} satisfies ColumnValueRegistry;
