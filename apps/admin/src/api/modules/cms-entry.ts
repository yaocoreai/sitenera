import type { CmsLinkTarget, CmsLinkValue } from "../../features/cms/public.ts";
import type { CmsModuleKind } from "../../features/cms/public.ts";
import type { CmsRecordStatus } from "../../features/cms/public.ts";
import { requestService } from "../http/function";

export type CmsEntry = Readonly<{
  id: string;
  siteId: string;
  moduleId: string;
  parentEntryId: string | null;
  sortOrder: number;
  status: CmsRecordStatus;
  revision: number;
  display: string | null;
  remark: string | null;
  page: CmsEntryPage | null;
  createdAt: string;
  updatedAt: string;
}>;

export type CmsEntryPage = Readonly<{
  id: string;
  routeKey: string;
  fullPath: string;
  templateKey: string;
  includeInSitemap: boolean;
  status: CmsRecordStatus;
  remark: string | null;
}>;

export type CmsEntryPageInput = Readonly<{
  routeKey: string;
  templateKey: string;
  remark?: string | null;
}>;

export type CmsEntryListQuery = Readonly<{
  moduleId: string;
  page?: number;
  pageSize?: number;
  status?: CmsEntry["status"];
  parentEntryId?: string;
}>;

export type CmsEntryList = Readonly<{
  items: readonly CmsEntry[];
  page: number;
  pageSize: number;
  total: number;
}>;

export type CmsEntryCreate = Readonly<{
  moduleId: string;
  requestId?: string;
  parentEntryId?: string | null;
  sortOrder?: number;
  placement?: "first";
  remark?: string | null;
  status?: CmsEntry["status"];
  page?: CmsEntryPageInput;
}>;

export type CmsEntryUpdate = Readonly<{
  entryId: string;
  expectedRevision: number;
  parentEntryId?: string | null;
  sortOrder?: number;
  remark?: string | null;
  status?: CmsEntry["status"];
  page?: CmsEntryPageInput;
}>;

export type CmsCategoryListScope = Readonly<{ listKey: string; categoryEntryId: string }>;

export type CmsEntryReorder = Readonly<{
  moduleId: string;
  entryId: string;
  direction: "asc" | "desc";
  afterEntryId?: string;
  beforeEntryId?: string;
  parentEntryId?: string | null;
  createdAtDirection?: "asc" | "desc";
  categoryList?: CmsCategoryListScope;
}>;

export type CmsEntryReorderResult = Readonly<{
  saved: boolean;
  anchor: number;
  located: boolean;
}>;

export type CmsEntryCopy = Readonly<{
  entryId: string;
}>;

export type CmsEntryDelete = Readonly<{
  entryId: string;
  expectedRevision: number;
}>;

export type CmsEntryQueryFilter = Readonly<{
  field: string;
  operator: string;
  value: unknown;
}>;

export type CmsEntryQuery = Readonly<{
  moduleId: string;
  locale?: string;
  keyword?: string;
  filters?: readonly CmsEntryQueryFilter[];
  sort?: Readonly<{
    field: string;
    direction: "asc" | "desc";
    createdAtDirection?: "asc" | "desc";
    sortOrderDirection?: "asc" | "desc";
  }>;
  page?: number;
  pageSize?: number;
  plainDocuments?: boolean;
  requirePage?: boolean;
  categoryList?: CmsCategoryListScope;
  includeHasChildren?: boolean;
  includeTotal?: boolean;
}>;

export type CmsEntryQueryItem = Readonly<{
  id: string;
  status: CmsEntry["status"];
  parentEntryId: string | null;
  sortOrder: number;
  createdAt: string;
  stale: boolean;
  hasChildren?: boolean;
  remark?: string | null;
  fields: Readonly<Record<string, unknown>>;
  moduleKey: string;
  presentation: Readonly<{
    title: string;
    image?: Readonly<{ assetId: string; url?: string }>;
    link?: CmsLinkValue;
  }>;
  page?: CmsEntryPage | null;
}>;

export type CmsEntryQueryResult = Readonly<{
  items: readonly CmsEntryQueryItem[];
  total: number;
  page: number;
  pageSize: number;
  hasMore?: boolean;
}>;

export type CmsEntryEditorResolveItem = Readonly<{
  reference: `module.${string}`;
  id: string;
  title?: string;
  image?: Readonly<{ assetId: string; url?: string }>;
  href?: string;
  remark?: string;
  link?: CmsLinkValue;
}>;

export type CmsEntryEditorResolveInput = Readonly<{
  siteId: string;
  entries: readonly Readonly<{
    reference?: string;
    id: string;
    target?: CmsLinkTarget;
  }>[];
}>;

export type CmsEntryField = Readonly<{
  key: string;
  label: string;
  type: string;
  control: string;
  operators: readonly string[];
  filterable: boolean;
  sortable: boolean;
  searchable: boolean | Readonly<{ weight?: number }>;
  localized: boolean;
  displayName: boolean;
  repeatable: boolean;
  referenceModuleId: string | null;
  order: number;
}>;

export type CmsEntrySchema = Readonly<{
  module: Readonly<{ id: string; key: string; name: string; type: CmsModuleKind }>;
  searchable: boolean;
  summary: Readonly<{
    title: readonly Readonly<{ key: string; label: string; type: string; referenceModuleId?: string }>[];
    image: readonly Readonly<{ key: string; label: string; type: string; referenceModuleId?: string }>[];
  }>;
  columns: readonly Readonly<{
    key: string;
    label: string;
    type: string;
    referenceModuleId?: string;
    valueSchema?: unknown;
    order: number;
    sortable: boolean;
    width?: number;
  }>[];
  filters: readonly Readonly<{
    key: string;
    label: string;
    type: string;
    referenceModuleId?: string;
    order: number;
    control: string;
    operators: readonly string[];
    options?: readonly Readonly<{ label: string; value: string | number }>[];
  }>[];
  fields: readonly CmsEntryField[];
}>;

export type CmsDeleted = Readonly<{
  id: string;
  deleted: true;
}>;

export const cmsEntryApi = {
  list: (input: CmsEntryListQuery, signal?: AbortSignal) =>
    requestService<CmsEntryList>("GET", "admin/cms-entry/list", input, { signal }),
  read: (input: Readonly<{ entryId: string }>, signal?: AbortSignal) =>
    requestService<CmsEntry>("GET", "admin/cms-entry/read", input, { signal }),
  create: (input: CmsEntryCreate) =>
    requestService<CmsEntry>("POST", "admin/cms-entry/create", input),
  copy: (input: CmsEntryCopy) =>
    requestService<CmsEntry>("POST", "admin/cms-entry/copy", input),
  update: (input: CmsEntryUpdate) =>
    requestService<CmsEntry>("PATCH", "admin/cms-entry/update", input),
  reorder: (input: CmsEntryReorder) =>
    requestService<CmsEntryReorderResult>("POST", "admin/cms-entry/reorder", input),
  delete: (input: CmsEntryDelete) =>
    requestService<CmsDeleted>("DELETE", "admin/cms-entry/delete", input),
  schema: (input: Readonly<{ moduleId: string }>) =>
    requestService<CmsEntrySchema>("GET", "admin/cms-entry/schema", input),
  query: (input: CmsEntryQuery) =>
    requestService<CmsEntryQueryResult>("POST", "admin/cms-entry/query", input),
  resolve: (input: CmsEntryEditorResolveInput) =>
    requestService<CmsEntryEditorResolveItem[]>("POST", "admin/cms-entry/resolve", input),
};
