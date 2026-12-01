import { keywordPages } from "./keyword-pages.ts";
import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import {
  generateSeoLocales,
  listSeoLocales,
  listSeoModules,
  listSeoPages,
  readSeoPage,
  readLandingDiagnostics,
  listSeoProfiles,
  readSeoSite,
  saveSeoLocale,
  saveSeoModule,
  saveSeoPage,
  updateSeoSite,
} from "./controller.ts";

export default defineRouteModule("cms-seo", {
  routes: [
    defineRoute("GET admin.cms-seo.keyword-pages", { handler: keywordPages }),
    defineRoute("GET admin.cms-seo.profile-list", { handler: listSeoProfiles }),
    defineRoute("GET admin.cms-seo.site-get", { handler: readSeoSite }),
    defineRoute("PATCH admin.cms-seo.site-update", { handler: updateSeoSite }),
    defineRoute("GET admin.cms-seo.module-list", { handler: listSeoModules }),
    defineRoute("PATCH admin.cms-seo.module-save", { handler: saveSeoModule }),
    defineRoute("GET admin.cms-seo.page-list", { handler: listSeoPages }),
    defineRoute("GET admin.cms-seo.page-read", { handler: readSeoPage }),
    defineRoute("GET admin.cms-seo.landing-diagnostics", { handler: readLandingDiagnostics }),
    defineRoute("PATCH admin.cms-seo.page-save", { handler: saveSeoPage }),
    defineRoute("GET admin.cms-seo.locale-list", { handler: listSeoLocales }),
    defineRoute("PATCH admin.cms-seo.locale-save", { handler: saveSeoLocale }),
    defineRoute("POST admin.cms-seo.locale-generate", { handler: generateSeoLocales }),
  ],
});
