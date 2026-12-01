import { readAnalyticsHistory } from "./history.ts";
import { readSerp, saveSerp } from "./serp/config.ts";
import { checkTerm, readSamples, readTrackingSummary } from "./serp/controller.ts";
import { bingReport, saveBing, syncBing } from "./bing-controller.ts";
import { saveKeywordPlans, landingPages, readKeywords, saveKeywords, searchReport, saveSearch, syncSearch } from "./search-controller.ts";
import { searchDropPages, searchDropSummary } from "./search-drop.ts";
import { defineRoute } from "../../common/route/definition.ts";
import { defineRouteModule } from "../../common/route/module.ts";
import {
  collectAnalytics,
  readAnalyticsOverviewRoute,
  readAnalyticsSettingsRoute,
} from "./controller.ts";

export default defineRouteModule("analytics", {
  routes: [
    defineRoute("GET admin.analytics.serp-settings", { handler: readSerp }),
    defineRoute("PATCH admin.analytics.serp-settings", { handler: saveSerp }),
    defineRoute("GET admin.analytics.serp-summary", { handler: readTrackingSummary }),
    defineRoute("GET admin.analytics.serp-samples", { handler: readSamples }),
    defineRoute("POST admin.analytics.serp-check", { handler: checkTerm }),
    defineRoute("GET admin.analytics.search-keywords", { handler: readKeywords }),
    defineRoute("PATCH admin.analytics.keyword-plans", { handler: saveKeywordPlans }),
    defineRoute("PATCH admin.analytics.search-keywords", { handler: saveKeywords }),
    defineRoute("GET admin.analytics.bing-performance", { handler: bingReport }),
    defineRoute("PATCH admin.analytics.bing-performance", { handler: saveBing }),
    defineRoute("POST admin.analytics.bing-sync", { handler: syncBing }),
    defineRoute("GET admin.analytics.search-landing-pages", { handler: landingPages }),
    defineRoute("GET admin.analytics.search-drop-summary", { handler: searchDropSummary }),
    defineRoute("GET admin.analytics.search-drop-pages", { handler: searchDropPages }),
    defineRoute("GET admin.analytics.search-performance", { handler: searchReport }),
    defineRoute("PATCH admin.analytics.search-performance", { handler: saveSearch }),
    defineRoute("POST admin.analytics.search-sync", { handler: syncSearch }),
    defineRoute("POST public.analytics.collect", { handler: collectAnalytics }),
    defineRoute("GET admin.analytics.settings", { handler: readAnalyticsSettingsRoute }),
    defineRoute("GET admin.analytics.history", { handler: readAnalyticsHistory }),
    defineRoute("GET admin.analytics.overview", { handler: readAnalyticsOverviewRoute }),
  ],
});
