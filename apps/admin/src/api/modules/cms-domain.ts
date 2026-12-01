import { requestService } from "../http/function";
import type { CmsCanonicalPolicy } from "../../features/cms/public.ts";

export type CmsDomain = Readonly<{
  id: string;
  siteId: string;
  host: string;
  defaultLocale: string | null;
  canonicalPolicy: CmsCanonicalPolicy;
  redirectTo: string | null;
  redirectStatusCode: number | null;
  recoveryEnabled: boolean;
  indexNowFileId: string | null;
  sortOrder: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}>;

export type CmsDomainListQuery = Readonly<{
  siteId: string;
  page?: number;
  pageSize?: number;
  keyword?: string;
  canonicalPolicy?: CmsDomain["canonicalPolicy"];
}>;

export type CmsDomainList = Readonly<{
  items: readonly CmsDomain[];
  page: number;
  pageSize: number;
  total: number;
}>;

export type CmsDomainCreate = Readonly<{
  siteId: string;
  host: string;
  defaultLocale?: string | null;
  canonicalPolicy?: CmsDomain["canonicalPolicy"];
  redirectTo?: string | null;
  redirectStatusCode?: number | null;
  recoveryEnabled?: boolean;
  indexNowFileId?: string | null;
}>;

export type CmsDomainUpdate = Readonly<{
  domainId: string;
  expectedRevision: number;
  host?: string;
  defaultLocale?: string | null;
  canonicalPolicy?: CmsDomain["canonicalPolicy"];
  redirectTo?: string | null;
  redirectStatusCode?: number | null;
  recoveryEnabled?: boolean;
  indexNowFileId?: string | null;
}>;

export type CmsDomainDelete = Readonly<{
  domainId: string;
  expectedRevision: number;
}>;

export type CmsDomainReorder = Readonly<{
  siteId: string;
  ids: readonly string[];
}>;

export type CmsDomainIndexNow = Readonly<{
  domainIds: readonly string[];
}>;

export type CmsDomainIndexNowResult = Readonly<{
  domainId: string;
  host: string | null;
  outcome: "submitted" | "skipped" | "failed";
  reason: "missing" | "alias" | "key" | "empty" | "rate_limit" | "rejected" | "unavailable" | null;
  urlCount: number;
}>;

export type CmsDeleted = Readonly<{
  id: string;
  deleted: true;
}>;

export const cmsDomainApi = {
  list: (input: CmsDomainListQuery) =>
    requestService<CmsDomainList>("GET", "admin/cms-domain/list", input),
  create: (input: CmsDomainCreate) =>
    requestService<CmsDomain>("POST", "admin/cms-domain/create", input),
  update: (input: CmsDomainUpdate) =>
    requestService<CmsDomain>("PATCH", "admin/cms-domain/update", input),
  delete: (input: CmsDomainDelete) =>
    requestService<CmsDeleted>("DELETE", "admin/cms-domain/delete", input),
  reorder: (input: CmsDomainReorder) =>
    requestService<{ items: readonly CmsDomain[] }>("POST", "admin/cms-domain/reorder", input),
  indexNow: (input: CmsDomainIndexNow) =>
    requestService<{ results: readonly CmsDomainIndexNowResult[] }>("POST", "admin/cms-domain/indexnow", input),
};
