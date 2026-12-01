import type { ReactNode } from "react";
import { ArrayListCard } from "@admin/common/form/array/list";
import { SummaryListItemActions } from "@admin/common/form/summary-list-item-actions";

export function SeoSummaryCard({
  title,
  description,
  onEdit,
  actions,
}: {
  title: string;
  description: string;
  onEdit: () => void;
  actions?: ReactNode;
}) {
  return (
    <ArrayListCard summary={{ title, description }} fallbackAlt={title} onEdit={onEdit}>
      {actions ?? <SummaryListItemActions canCopy={false} canDelete={false} onEdit={onEdit} />}
    </ArrayListCard>
  );
}
