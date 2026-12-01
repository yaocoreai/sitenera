import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { configuration, overview, details, start, cancel, versions, inspect, recheck, recheckUrl } from "./controller.ts";

import { clearPageWarmCache, clearWarmCache, warmTargets } from "./warm.ts";

export default defineRouteModule("cms-seo-audit", {
  routes: [
    defineRoute("GET admin.cms-seo-audit.warm-targets", { handler: warmTargets }),
    defineRoute("POST admin.cms-seo-audit.clear-warm-cache", { handler: clearWarmCache }),
    defineRoute("POST admin.cms-seo-audit.clear-page-warm-cache", { handler: clearPageWarmCache }),
    defineRoute("GET admin.cms-seo-audit.configuration", { handler: configuration }),
    defineRoute("GET admin.cms-seo-audit.overview", { handler: overview }),
    defineRoute("GET admin.cms-seo-audit.details", { handler: details }),
    defineRoute("POST admin.cms-seo-audit.start", { handler: start }),
    defineRoute("POST admin.cms-seo-audit.cancel", { handler: cancel }),
    defineRoute("GET admin.cms-seo-audit.versions", { handler: versions }),
    defineRoute("POST admin.cms-seo-audit.inspect", { handler: inspect }),
    defineRoute("POST admin.cms-seo-audit.recheck-url", { handler: recheckUrl }),
    defineRoute("POST admin.cms-seo-audit.recheck", { handler: recheck }),
  ],
});
