import { cmsAssetApi } from "./cms-asset";
import { cmsConsentApi } from "./cms-consent";
import { cmsCalls } from "./cms-calls";
import { cmsDomainApi } from "./cms-domain";
import { cmsEntryApi } from "./cms-entry";
import { cmsInjectionApi } from "./cms-injection";
import { cmsManifestApi } from "./cms-manifest";
import { cmsMerchantApi } from "./cms-merchant";
import { cmsFieldApi } from "./cms-field";
import { cmsModuleApi } from "./cms-module";
import { cmsRedirectApi } from "./cms-redirect";
import { cmsSeoApi } from "./cms-seo";
import { cmsSiteApi } from "./cms-site";
import { cmsSyncApi } from "./cms-sync";

export const cmsApi = Object.freeze({
  ...cmsCalls,
  site: cmsSiteApi,
  consent: cmsConsentApi,
  domain: cmsDomainApi,
  redirect: cmsRedirectApi,
  module: cmsModuleApi,
  entry: cmsEntryApi,
  field: cmsFieldApi,
  seo: cmsSeoApi,
  merchant: cmsMerchantApi,
  manifest: cmsManifestApi,
  injection: cmsInjectionApi,
  asset: cmsAssetApi,
  sync: cmsSyncApi,
});
