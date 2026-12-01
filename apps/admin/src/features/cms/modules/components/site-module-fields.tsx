import { AppTable, type AppTableColumnDef } from "@admin/common/table";
import { Badge } from "@admin/common/ui/badge";
import { t, msg } from "@admin/common/i18n";
import { getFieldCapabilities, fieldVisibilityLabel, type FieldDefinitionRow } from "../../field/lib/field-definition";

const sections = [
  { title: "Module fields", description: msg("Fields stored on the module itself."), targetType: "siteModule" },
  { title: "Entry fields", description: msg("Shared fields available to every entry."), targetType: "siteModuleEntry" },
] as const;

const columns: AppTableColumnDef<FieldDefinitionRow>[] = [
  { accessorKey: "label", header: msg("Property"), cell: ({ row }) => <div><div className="font-medium">{row.original.label}</div><div className="font-mono text-xs text-muted-foreground">{row.original.key}</div></div> },
  { accessorKey: "type", header: "Type", cell: ({ row }) => <span className="font-mono text-sm">{t(row.original.type)}</span> },
  { id: "rules", header: msg("Rules"), cell: ({ row }) => <div className="flex flex-wrap gap-1">
    <Badge variant="outline">{t(fieldVisibilityLabel(row.original.visibility))}</Badge>
    <Badge variant={row.original.status === "active" ? "default" : "secondary"}>{t(row.original.status === "active" ? "Visible" : "Hidden")}</Badge>
    {row.original.required ? <Badge variant="secondary">{t("Required")}</Badge> : null}
    {row.original.localized && getFieldCapabilities(row.original.type).localizable ? <Badge variant="secondary">{t("Locale")}</Badge> : null}
  </div> },
];

export function SiteModuleFields({ definitions }: { definitions: readonly FieldDefinitionRow[] }) {
  const sorted = [...definitions].sort((left, right) => left.sortOrder - right.sortOrder || left.key.localeCompare(right.key));
  return <div className="space-y-5 bg-muted/20 p-4">
    {sections.map((section) => <section key={section.targetType} className="space-y-3">
      <div><h3 className="font-medium">{t(section.title)}</h3><p className="text-xs text-muted-foreground">{t(section.description)}</p></div>
      <AppTable data={sorted.filter((definition) => definition.targetType === section.targetType)} columns={columns} getRowId={(definition) => definition.id}
        emptyMessage={t("No {section}", { section: t(section.title) })} enableColumnPinning={false} />
    </section>)}
  </div>;
}
