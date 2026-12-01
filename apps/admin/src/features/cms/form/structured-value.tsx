import { t } from "@admin/common/i18n";
import { cn } from "@admin/common/utils/style";
import type { cmsSchemaDocumentValueTypes } from "../contract/schema-document.ts";

type SchemaFlags = typeof cmsSchemaDocumentValueTypes;
type SchemaType = { [K in keyof SchemaFlags]: SchemaFlags[K] extends true ? K : never }[keyof SchemaFlags];

export const cmsStructuredValueTypes = ["object", "array", "tree", "table"] as const;
export type CmsStructuredValueType = (typeof cmsStructuredValueTypes)[number];
type StructuredValuePartition = CmsStructuredValueType extends Exclude<SchemaType, "select">
  ? Exclude<SchemaType, "select"> extends CmsStructuredValueType ? true : never
  : never;
const structuredValuePartition: StructuredValuePartition = true;
void structuredValuePartition;

const structuredValueTypeNames = new Set<string>(cmsStructuredValueTypes);

export function isCmsStructuredValueType(
  type: string | undefined,
): type is CmsStructuredValueType {
  return typeof type === "string" && structuredValueTypeNames.has(type);
}

function isSetObject(value: unknown) {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value as object).length > 0
  );
}

function collectionCount(value: unknown) {
  return Array.isArray(value) ? value.length : 0;
}

function treeNodeCount(value: unknown): number {
  if (!Array.isArray(value)) return 0;
  return value.reduce((total, node) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return total;
    return total + 1 + treeNodeCount((node as { children?: unknown }).children);
  }, 0);
}

function countedLabel(count: number) {
  return count > 0 ? t("Set (+{count})", { count }) : t("Unset");
}

const structuredValueLabels = {
  object: (value) => t(isSetObject(value) ? "Set" : "Unset"),
  tree: (value) => countedLabel(treeNodeCount(value)),
  array: (value) => countedLabel(collectionCount(value)),
  table: (value) => countedLabel(collectionCount(value)),
} satisfies Record<CmsStructuredValueType, (value: unknown) => string>;

/** List/summary label: `Set`, `Set (+32)`, or `Unset`. */
export function formatCmsStructuredValue(
  type: CmsStructuredValueType,
  value: unknown,
) {
  return structuredValueLabels[type](value);
}

/** Read-only object / array / table chrome for lists and summaries. */
export function CmsStructuredValue({
  type,
  value,
  className,
}: {
  type: CmsStructuredValueType;
  value: unknown;
  className?: string;
}) {
  const label = formatCmsStructuredValue(type, value);
  const empty = label === t("Unset");
  return (
    <span
      className={cn(
        "text-sm",
        empty && "text-muted-foreground",
        className,
      )}
      title={label}
    >
      {label}
    </span>
  );
}
