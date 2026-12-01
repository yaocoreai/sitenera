import type { CmsModuleKind } from "../../features/cms/public.ts";
import type { CmsRecordStatus } from "../../features/cms/public.ts";
import type { CmsVisibility } from "../../features/cms/public.ts";
import { requestService } from "../http/function";

export type CmsModule = Readonly<{
  id: string;
  siteId: string;
  parentKey: string | null;
  view?: "table" | "tree";
  listCreatedAt?: "asc" | "desc";
  categoryLists?: readonly { key: string; field: string; includePrimaryParent?: boolean; includeDescendants?: boolean }[];
  key: string;
  name: string;
  groupKey: string;
  type: CmsModuleKind;
  visibility: CmsVisibility;
  routePrefix: string;
  defaultTemplateKey: string | null;
  sortOrder: number;
  status: CmsRecordStatus;
  revision: number;
  entryCount: number;
  createdAt: string;
  updatedAt: string;
}>;

export type CmsModuleListQuery = Readonly<{
  siteId: string;
  keyword?: string;
  status?: CmsModule["status"];
}>;

export type CmsModuleList = Readonly<{
  items: readonly CmsModule[];
  total: number;
}>;

export const cmsModuleApi = {
  list: (input: CmsModuleListQuery) =>
    requestService<CmsModuleList>("GET", "admin/cms-module/list", input),
};
