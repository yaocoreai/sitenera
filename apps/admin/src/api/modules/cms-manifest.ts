import type { CmsRecordStatus } from "../../features/cms/public.ts";
import { requestService } from "../http/function";

export type CmsManifest = Readonly<{
  id: string;
  siteId: string;
  domainId: string | null;
  remark: string | null;
  manifestJson: Readonly<Record<string, unknown>>;
  status: CmsRecordStatus;
  revision: number;
  createdAt: string;
  updatedAt: string;
}>;

export const cmsManifestApi = {
  list: (input: Readonly<{ siteId: string; domainId?: string; status?: string }>) =>
    requestService<readonly CmsManifest[]>("GET", "admin/cms-manifest/list", input),
  create: (input: Readonly<Record<string, unknown> & { siteId: string }>) =>
    requestService<CmsManifest>("POST", "admin/cms-manifest/create", input),
  update: (input: Readonly<Record<string, unknown> & { templateId: string }>) =>
    requestService<CmsManifest>("PATCH", "admin/cms-manifest/update", input),
  delete: (input: Readonly<Record<string, unknown> & { templateId: string }>) =>
    requestService<{ id: string; deleted: true }>("DELETE", "admin/cms-manifest/delete", input),
};
