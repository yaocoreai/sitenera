import { useMemo, useState } from "react";
import type { ColumnOrderState, ExpandedState, VisibilityState } from "@tanstack/react-table";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { t, msg } from "@admin/common/i18n";
import { PageHeader } from "@admin/common/shell/page-header";
import { cmsRecordStatuses } from "../../contract/record-status.ts";
import type { FieldDefinitionRow } from "../../field/lib/field-definition";
import { useCmsSite } from "../../site/site-state";
import { createSiteModuleColumns } from "../components/site-module-columns";
import { SiteModuleFields } from "../components/site-module-fields";
import { SITE_MODULE_MENU_NODE_KEY, sortSiteModules, type SiteModuleRow, toErrorMessage } from "../lib/site-module";
import { siteModulesQueryOptions, listAllModuleProperties } from "../lib/site-modules";

const querySchema = z.object({ keyword: z.string(), status: z.enum(["all", ...cmsRecordStatuses]) });
type QueryValues = z.infer<typeof querySchema>;

function hasExpandedRow(expanded: ExpandedState) {
  return expanded === true || Object.values(expanded).some(Boolean);
}

export default function SiteModuleManagementPage() {
  const { activeSiteId, activeSite, isLoading: sitesLoading, error: sitesError } = useCmsSite();
  const [filters, setFilters] = useState<QueryValues>({ keyword: "", status: "all" });
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);

  const modulesQuery = useQuery({ ...siteModulesQueryOptions(activeSiteId), enabled: Boolean(activeSiteId) });
  const definitionsQuery = useQuery({ queryKey: ["cms", "field", "site-module", activeSiteId], queryFn: () => listAllModuleProperties(activeSiteId), enabled: Boolean(activeSiteId) && hasExpandedRow(expanded) });
  const columns = useMemo(() => createSiteModuleColumns(), []);
  const queryFields = useMemo<FormFieldSchema<QueryValues>[]>(() => [
    { name: "keyword", label: "Keywords", type: "input", placeholder: msg("Search key, name, group, or route prefix") },
    { name: "status", label: "Status", type: "select", options: [{ label: msg("All statuses"), value: "all" }, { label: "Active", value: "active" }, { label: "Inactive", value: "inactive" }] },
  ], []);
  const rows = useMemo(() => {
    const keyword = filters.keyword.trim().toLowerCase();
    return sortSiteModules(modulesQuery.data ?? []).filter((module) =>
      (!keyword || [module.key, module.name, module.groupKey, module.routePrefix].some((value) => value.toLowerCase().includes(keyword))) &&
      (filters.status === "all" || module.status === filters.status));
  }, [modulesQuery.data, filters.keyword, filters.status]);
  const definitionsByModule = useMemo(() => {
    const grouped = new Map<string, FieldDefinitionRow[]>();
    for (const definition of definitionsQuery.data ?? []) grouped.set(definition.ownerId, [...(grouped.get(definition.ownerId) ?? []), definition]);
    return grouped;
  }, [definitionsQuery.data]);
  const activeFilterCount = [filters.keyword.trim(), filters.status !== "all" ? filters.status : ""].filter(Boolean).length;

  return <AccessPageGuard nodeKey={SITE_MODULE_MENU_NODE_KEY}>
    <div className="flex min-w-0 flex-col gap-5">
      <PageHeader title={t("Site module management")} description={t("View modules and their field definitions.")} />
      <AppDataView<QueryValues, SiteModuleRow>
        className="w-full min-w-0"
        filterForm={{ schema: querySchema, defaultValues: filters, fields: queryFields, layout: { columns: { base: 1, md: 3 }, maxWidth: "full" }, onSubmit: async (values) => setFilters(values), onReset: () => setFilters({ keyword: "", status: "all" }) }}
        toolbar={{ showFilterToggle: true, filterCount: activeFilterCount, right: <AppDataViewOptions<SiteModuleRow> columns={columns} columnVisibility={columnVisibility} columnOrder={columnOrder} onColumnVisibilityChange={setColumnVisibility} onColumnOrderChange={setColumnOrder} /> }}
        table={{
          data: rows, columns, getRowId: (module) => module.id,
          expandable: { expanded, onExpandedChange: setExpanded, getRowCanExpand: () => true, renderExpandedContent: (module) => definitionsQuery.isError ? <p className="p-4 text-sm text-destructive">{toErrorMessage(definitionsQuery.error, msg("Failed to load CMS sites or site modules."))}</p> : definitionsQuery.data ? <SiteModuleFields definitions={definitionsByModule.get(module.id) ?? []} /> : <p className="p-4 text-sm text-muted-foreground">{t("Loading...")}</p> },
          emptyMessage: activeSiteId ? msg("No site modules") : "Site could not be loaded",
          isLoading: modulesQuery.data === undefined && (sitesLoading || modulesQuery.isLoading),
          isError: (Boolean(sitesError) && !activeSite) || (modulesQuery.isError && modulesQuery.data === undefined),
          errorMessage: toErrorMessage(sitesError ?? modulesQuery.error ?? definitionsQuery.error, msg("Failed to load CMS sites or site modules.")),
          columnVisibility, onColumnVisibilityChange: setColumnVisibility, columnOrder, onColumnOrderChange: setColumnOrder,
        }}
      />
    </div>
  </AccessPageGuard>;
}
