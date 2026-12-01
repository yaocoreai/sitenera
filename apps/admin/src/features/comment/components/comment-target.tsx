import { Boxes, Globe } from "lucide-react";

import type { CommentItem } from "@admin/api/modules/comment";
import { ObjectSummaryMedia } from "@admin/common/form/object/object-summary-media";
import {
  type CmsColumnLinkPreview,
  ModuleEntryColumnValue,
} from "@admin/features/cms/public";
import { commentEntryTargetType, commentSiteTargetType } from "../lib/comment-admin";

export function CommentTargetValue({
  row,
  labels,
  previews,
}: {
  row: CommentItem;
  labels?: ReadonlyMap<string, string>;
  previews?: ReadonlyMap<string, CmsColumnLinkPreview>;
}) {
  const moduleKey = row.target?.moduleKey?.trim();
  if (row.targetType === commentEntryTargetType && moduleKey && row.targetId) {
    return (
      <ModuleEntryColumnValue
        type="module"
        value={{ reference: `module.${moduleKey}`, id: row.targetId }}
        labels={labels}
        previews={previews}
      />
    );
  }
  const title = row.target?.title.trim() || row.targetId || "Comment";
  const href = row.target?.href?.trim();
  const icon = row.targetType === commentSiteTargetType
    ? <Globe className="size-4" />
    : <Boxes className="size-4" />;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <ObjectSummaryMedia icon={icon} fallbackAlt={title} />
      <div className="min-w-0">
        <div className="truncate text-sm" title={title}>{title}</div>
        {href && href !== title ? (
          <div className="truncate font-mono text-[10px] leading-none text-muted-foreground" title={href}>
            {href}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function commentTargetValues(rows: readonly CommentItem[]) {
  return rows.flatMap((row) => {
    const moduleKey = row.target?.moduleKey?.trim();
    return row.targetType === commentEntryTargetType && moduleKey && row.targetId
      ? [{ reference: `module.${moduleKey}`, id: row.targetId }]
      : [];
  });
}
