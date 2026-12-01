import type { CmsModuleKind } from "../../features/cms/public.ts";
import type { CmsSummaryRole } from "../../features/cms/public.ts";
import type { CmsSyncMode } from "../../features/cms/public.ts";
import type { CmsVisibility } from "../../features/cms/public.ts";
import { requestService } from "../http/function";

export type ThemeInstallValueSchema = Readonly<{
  type: string;
  locale?: boolean;
  reference?: string;
  fields?: readonly ThemeInstallProperty[];
  items?: ThemeInstallValueSchema;
  options?: readonly Readonly<{ label: string; value: string | number }>[];
  columns?: readonly string[];
  columnForm?: string;
  minItems?: number;
  maxItems?: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  area?: string;
  presentation?: Readonly<{ stableId?: boolean }>;
}>;

export type ThemeInstallProperty = ThemeInstallValueSchema & Readonly<{
  key: string;
  label: string;
  description?: string;
  required?: boolean;
  default?: unknown;
  searchable?: boolean;
  summary?: CmsSummaryRole;
  visibility?: CmsVisibility;
}>;

export type ThemeInstallTemplate = Readonly<{
  key: string;
  instanceKey: string;
  label: string;
}>;

export type ThemeInstallDefinition = Readonly<{
  site?: Readonly<{ properties?: readonly ThemeInstallProperty[] }>;
  templates?: readonly ThemeInstallTemplate[];
  modules?: readonly Readonly<{
    key: string;
    name: string;
    kind?: CmsModuleKind;
    visibility?: CmsVisibility;
    sitemap?: boolean;
    parentKey?: string | null;
    view?: "table" | "tree";
    listCreatedAt?: "asc" | "desc";
    categoryLists?: readonly { key: string; field: string; includePrimaryParent?: boolean; includeDescendants?: boolean }[];
    routePrefix?: string;
    templateKey?: string;
    moduleProperties?: readonly ThemeInstallProperty[];
    entryProperties?: readonly ThemeInstallProperty[];
  }>[];
}>;

export type { CmsSyncMode };

export type CmsSyncInput = Readonly<{
  siteId?: string;
  mode?: CmsSyncMode;
}>;

export type CmsSyncResult = Readonly<{
  siteId: string;
  modules: number;
  properties: number;
}>;

export const cmsSyncApi = {
  sync: (input: CmsSyncInput) =>
    requestService<CmsSyncResult>("POST", "admin/cms-sync/sync", input),
};
