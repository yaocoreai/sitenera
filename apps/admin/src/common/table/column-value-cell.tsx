import { useColumnValueRenderer } from "@admin/common/data/column-value-context";
import type { ColumnValueRendererProps } from "@admin/common/data/column-value";
import { requestAppForm } from "@admin/common/form/app-form-load";
import { t } from "@admin/common/i18n";

function plainColumnText(value: unknown) {
  if (value == null || value === "") return "—";
  if (typeof value === "boolean") return value ? t("Yes") : t("No");
  if (typeof value === "string" || typeof value === "number") return String(value);
  return "—";
}

export function TypedColumnCell({
  type,
  value,
  context,
}: {
  type: string;
  value: unknown;
  context?: Omit<ColumnValueRendererProps, "type" | "value">;
}) {
  requestAppForm();
  const renderer = useColumnValueRenderer(type);
  if (renderer) return renderer({ type, value, ...context });
  const text = plainColumnText(value);
  return (
    <span className="line-clamp-2 text-sm" title={text}>
      {text}
    </span>
  );
}
