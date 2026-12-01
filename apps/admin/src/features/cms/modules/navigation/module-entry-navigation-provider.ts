import { Database, FileText, type LucideIcon } from "lucide-react";

import { msg } from "@admin/common/i18n";
import {
  defineAdminShellQueryProvider,
  type AdminShellNavigationContribution,
} from "@admin/common/shell/definition";
import type { AdminSidebarMenuGroup } from "@admin/common/shell/navigation";
import { cmsModuleKindEntryPage, cmsModuleKindHasPages } from "../../contract/module-kind.ts";
import { sortSiteModules } from "../lib/site-module-order.ts";
import type { SiteModuleRow } from "../lib/site-module.ts";
import { siteModulesQueryKey, listAllSiteModules } from "../lib/site-modules";

function contributeModuleEntryGroup(
  key: string,
  label: string,
  icon: LucideIcon,
  modules: readonly SiteModuleRow[],
): AdminSidebarMenuGroup | undefined {
  if (modules.length === 0) return undefined;
  return {
    type: "group",
    key,
    label,
    icon,
    children: sortSiteModules(modules).map((module) => ({
      type: "menu",
      key: `cms-module-entry-${module.id}`,
      label: module.name,
      literalLabel: true,
      routeLabel: { id: msg("{name} entries"), values: { name: module.name } },
      href: `/cms/modules/${module.id}/entries`,
    })),
  };
}

export const moduleEntryNavigationProvider = defineAdminShellQueryProvider({
  key: "cms-module-entry-navigation",
  kind: "query",
  enabled: (context) => Boolean(context.scopeId),
  queryKey: (context) => siteModulesQueryKey(context.scopeId),
  load: (context) => listAllSiteModules(context.scopeId),
  staleTime: 5 * 60_000,
  gcTime: 30 * 60_000,
  contribute: (modules): readonly AdminShellNavigationContribution[] => {
    const children = [
      contributeModuleEntryGroup(
        "cms-page-entries",
        msg("Pages"),
        FileText,
        modules.filter((module) => cmsModuleKindHasPages(module.type)),
      ),
      contributeModuleEntryGroup(
        "cms-model-entries",
        msg("Models"),
        Database,
        modules.filter((module) => cmsModuleKindEntryPage(module.type) === "forbidden"),
      ),
    ].filter((group) => group !== undefined);
    if (children.length === 0) return [];
    return [
      {
        surface: "navigation",
        contribution: {
          slotKey: "content-dynamic-resources",
          children,
        },
      },
    ];
  },
});
