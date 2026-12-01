import type { CmsConsentPurpose, CmsDocumentInjectionPlacement, CmsInjectionStatus } from "../../features/cms/public.ts";
import { requestService } from "../http/function";

export type CmsDocumentInjection = Readonly<{
  id: string;
  siteId: string;
  domainId: string | null;
  remark: string | null;
  snippets: readonly { placement: CmsDocumentInjectionPlacement; code: string; sandbox?: boolean }[];
  subscriptions: readonly { code: string }[];
  requiredConsent: readonly CmsConsentPurpose[];
  status: CmsInjectionStatus;
  sortOrder: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}>;

export const cmsInjectionApi = {
  list: (input: Readonly<{ siteId: string }>) =>
    requestService<readonly CmsDocumentInjection[]>("GET", "admin/cms-injection/list", input),
  get: (input: Readonly<{ injectionId: string }>) =>
    requestService<CmsDocumentInjection>("GET", "admin/cms-injection/get", input),
  create: (input: Readonly<Record<string, unknown> & { siteId: string }>) =>
    requestService<CmsDocumentInjection>("POST", "admin/cms-injection/create", input),
  update: (input: Readonly<Record<string, unknown> & { injectionId: string }>) =>
    requestService<CmsDocumentInjection>("PATCH", "admin/cms-injection/update", input),
  delete: (input: Readonly<{ injectionId: string; expectedRevision: number }>) =>
    requestService<{ id: string; deleted: true }>("DELETE", "admin/cms-injection/delete", input),
};
