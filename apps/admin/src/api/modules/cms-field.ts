import type { CmsDefinitionOwner, CmsDefinitionTarget } from "../../features/cms/public.ts";
import type { CmsRecordStatus } from "../../features/cms/public.ts";
import type { CmsVisibility } from "../../features/cms/public.ts";
import { requestService } from "../http/function";

export type CmsFieldDefinition = Readonly<{
  id: string;
  siteId: string;
  ownerType: CmsDefinitionOwner;
  ownerId: string;
  targetType: CmsDefinitionTarget;
  key: string;
  label: string;
  description: string | null;
  type: string;
  storageType: string;
  referenceModuleId: string | null;
  queryOperators: readonly string[];
  validation: unknown;
  presentation: Readonly<{ summary?: "title" | "image" }> | null;
  required: boolean;
  repeatable: boolean;
  searchable: boolean | Readonly<{ weight?: number }>;
  indexed: boolean;
  filterable: boolean;
  sortable: boolean;
  aggregatable: boolean;
  localized: boolean;
  displayName: boolean;
  sortOrder: number;
  status: CmsRecordStatus;
  visibility: CmsVisibility;
}>;

export type CmsFieldDefinitionListQuery = Readonly<{
  siteId: string;
  page?: number;
  pageSize?: number;
  ownerType?: string;
  ownerId?: string;
  key?: string;
  status?: CmsRecordStatus;
}>;

export type CmsFieldPage<T> = Readonly<{
  items: readonly T[];
  page: number;
  pageSize: number;
  total: number;
}>;

export const cmsFieldApi = {
  read: (input: Readonly<{ ownerType: "site" | "siteModule" | "siteModuleEntry"; ownerId: string; locale?: string }>) =>
    requestService<Readonly<{ revision: number; fields: Readonly<Record<string, unknown>> }>>("GET", "admin/cms-field/read", input),
  save: (input: Readonly<{ ownerType: "site" | "siteModule" | "siteModuleEntry"; ownerId: string; expectedRevision: number; values: Readonly<Record<string, unknown>> }>) =>
    requestService<Readonly<{ revision: number }>>("POST", "admin/cms-field/save", input),
  list: (input: CmsFieldDefinitionListQuery) =>
    requestService<CmsFieldPage<CmsFieldDefinition>>("GET", "admin/cms-field/list", input),
};
