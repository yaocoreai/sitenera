import type { CmsRedirectStatusCode } from "../../features/cms/public.ts";
import { requestService } from "../http/function";

export type { CmsRedirectStatusCode };

export type CmsRedirect = Readonly<{
  id: string;
  siteId: string;
  host: string | null;
  fromPath: string;
  toPath: string;
  statusCode: CmsRedirectStatusCode;
  remark: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}>;

export type CmsRedirectListQuery = Readonly<{
  siteId: string;
  page?: number;
  pageSize?: number;
  host?: string;
  fromPath?: string;
}>;

export type CmsRedirectList = Readonly<{
  items: readonly CmsRedirect[];
  page: number;
  pageSize: number;
  total: number;
}>;

export type CmsRedirectCreate = Readonly<{
  siteId: string;
  host?: string | null;
  fromPath: string;
  toPath: string;
  statusCode?: CmsRedirectStatusCode;
  remark?: string | null;
}>;

export type CmsRedirectUpdate = Readonly<{
  redirectId: string;
  expectedRevision: number;
  host?: string | null;
  fromPath?: string;
  toPath?: string;
  statusCode?: CmsRedirectStatusCode;
  remark?: string | null;
}>;

export type CmsRedirectDelete = Readonly<{
  redirectId: string;
  expectedRevision: number;
}>;

export type CmsRedirectDeleted = Readonly<{
  id: string;
  deleted: true;
}>;

export const cmsRedirectApi = {
  list: (input: CmsRedirectListQuery) =>
    requestService<CmsRedirectList>("GET", "admin/cms-redirect/list", input),
  create: (input: CmsRedirectCreate) =>
    requestService<CmsRedirect>("POST", "admin/cms-redirect/create", input),
  update: (input: CmsRedirectUpdate) =>
    requestService<CmsRedirect>("PATCH", "admin/cms-redirect/update", input),
  delete: (input: CmsRedirectDelete) =>
    requestService<CmsRedirectDeleted>("DELETE", "admin/cms-redirect/delete", input),
};
