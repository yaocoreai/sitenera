import { requestService } from "../http/function";
import type { CmsConsent } from "./cms-site";

export type CmsConsentRecord = Readonly<{
  siteId: string;
  revision: number | null;
  consent: CmsConsent | null;
}>;

export const cmsConsentApi = {
  read: (input: Readonly<{ siteId: string }>) =>
    requestService<CmsConsentRecord>("GET", "admin/cms-consent/read", input),
  update: (input: Readonly<{ siteId: string; expectedRevision?: number; consent: CmsConsent | null }>) =>
    requestService<CmsConsentRecord>("PATCH", "admin/cms-consent/update", input),
};
