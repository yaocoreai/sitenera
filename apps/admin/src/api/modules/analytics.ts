import { requestService } from "../http/function";

export type AnalyticsBreakdown = readonly { key: string; pageviews: number; label?: string; path?: string }[];

export type AnalyticsBucket = Readonly<{ key: string; pageviews: number; sessions: number }>;

export type AnalyticsOverview = Readonly<{
  from: string;
  to: string;
  scope: "telemetry" | "rollup" | "mixed";
  sampled: boolean;
  trafficSampled?: boolean;
  usersAvailable: boolean;
  trafficAvailable?: boolean;
  dailyTrafficAvailable?: boolean;
  cumulative: boolean;
  note?: string;
  totals: Readonly<{
    pageviews: number;
    sessions: number;
    users: number | null;
    engagedSessions: number | null;
    newVisitors: number;
    engagementMs: number | null;
  }>;
  series: readonly { day: string; pageviews: number; sessions: number; users: number | null }[];
  pages: AnalyticsBreakdown;
  channels: AnalyticsBreakdown;
  countries: AnalyticsBreakdown;
  countriesIncludeArchive?: boolean;
  devices: AnalyticsBreakdown;
  browsers: AnalyticsBreakdown;
  domains: AnalyticsBreakdown;
  locales: AnalyticsBreakdown;
  sources: AnalyticsBreakdown;
  referrers: AnalyticsBreakdown;
  campaigns: AnalyticsBreakdown;
  landingPages: AnalyticsBreakdown;
  pageEngagement: AnalyticsBreakdown;
  operatingSystems: AnalyticsBreakdown;
  regions: AnalyticsBreakdown;
  screens: AnalyticsBreakdown;
  hours: AnalyticsBreakdown;
  clicks: AnalyticsBreakdown;
  externals: AnalyticsBreakdown;
  copies: AnalyticsBreakdown;
  shares: AnalyticsBreakdown;
  downloads: AnalyticsBreakdown;
  videos: AnalyticsBreakdown;
  scrolls: AnalyticsBreakdown;
  searches: AnalyticsBreakdown;
  searchMisses: AnalyticsBreakdown;
  searchClicks: AnalyticsBreakdown;
  conversions: AnalyticsBreakdown;
  features: AnalyticsBreakdown;
  vitals: readonly { key: string; pageviews: number; metric: number }[];
  errors: AnalyticsBreakdown;
  weekday: Readonly<{ pageviews: number; sessions: number }>;
  weekend: Readonly<{ pageviews: number; sessions: number }>;
  weeks: readonly AnalyticsBucket[];
  months: readonly AnalyticsBucket[];
  comparison: Readonly<{ from: string; to: string; pageviews: number; sessions: number; users: number | null; newVisitors: number }> | null;
  yearAgo: Readonly<{ from: string; to: string; pageviews: number; sessions: number; users: number | null; newVisitors: number }> | null;
  quality: Readonly<{
    returningVisitors: number | null;
    activeUsers7: number | null;
    activeUsers30: number | null;
    bounceRate: number | null;
    pagesPerSession: number | null;
    pagesPerUser: number | null;
  }>;
  retention: Readonly<{
    available: boolean;
    note?: string;
    cohorts: readonly { day: string; users: number; day1: number | null; day7: number | null; day30: number | null }[];
    frequency: AnalyticsBreakdown;
    gaps: AnalyticsBreakdown;
    streaks: AnalyticsBreakdown;
  }>;
}>;

export type AnalyticsHistory =
  | { available: false }
  | { available: true; pages: number; rows: readonly Record<string, string | number | null>[] };

export const analyticsApi = {
  settings: (siteId: string) => requestService<{ timezone: string }>("GET", "admin/analytics/settings", { siteId }),
  history: (day: string, page: number) =>
    requestService<AnalyticsHistory>("GET", "admin/analytics/history", { day, page }),
  overview: (input: Readonly<{ siteId: string; from: string; to: string }>) =>
    requestService<AnalyticsOverview>("GET", "admin/analytics/overview", input),
};

export type SearchPerformance = {
  property: string; country: string; device: string; configured: boolean; keywords: string[];
  revision: number; syncedAt: string | null; error: string | null; from: string; to: string;
  daily: { day: string; keyword: string; clicks: number; impressions: number; position: number }[];
};

export type TrackingFrequency = "daily" | "every_3_days" | "weekly" | "manual";
export type MonitoringPlan = { enabled: boolean; channelIds: string[] | null; frequency: TrackingFrequency };
export type TrackedKeywords = Pick<SearchPerformance, "keywords" | "revision"> & { inheritedFrequency: TrackingFrequency | null; plans: (MonitoringPlan & { keyword: string })[] };
export const trackedKeywordsApi = {
  read: () => requestService<TrackedKeywords>("GET", "admin/analytics/search-keywords"),
  savePlans: (input: MonitoringPlan & { keywords: string[]; revision: number; channelIds: string[] }) =>
    requestService<TrackedKeywords>("PATCH", "admin/analytics/keyword-plans", input),
  save: (input: Pick<TrackedKeywords, "keywords" | "revision">) => requestService<TrackedKeywords>("PATCH", "admin/analytics/search-keywords", input),
};

export type SearchLandingPage = { url: string; clicks: number; impressions: number; ctr: number; position: number };

export const searchPerformanceApi = {
  landingPages: (keyword: string, page: number) => requestService<{
    configured: boolean; from: string; to: string; items: SearchLandingPage[]; hasMore: boolean;
  }>("GET", "admin/analytics/search-landing-pages", { keyword, page }),
  read: () => requestService<SearchPerformance>("GET", "admin/analytics/search-performance"),
  save: (input: Pick<SearchPerformance, "property" | "country" | "device" | "revision"> & { account?: string }) =>
    requestService<SearchPerformance>("PATCH", "admin/analytics/search-performance", input),
  sync: () => requestService<SearchPerformance>("POST", "admin/analytics/search-sync"),
};

export type BingPerformance = Pick<SearchPerformance, "configured" | "revision" | "syncedAt" | "error" | "from" | "to"> & {
  site: string;
  weekly: SearchPerformance["daily"];
};

export const bingPerformanceApi = {
  read: () => requestService<BingPerformance>("GET", "admin/analytics/bing-performance"),
  save: (input: { site: string; apiKey?: string; revision: number }) =>
    requestService<BingPerformance>("PATCH", "admin/analytics/bing-performance", input),
  sync: () => requestService<BingPerformance>("POST", "admin/analytics/bing-sync"),
};

export type SearchEngine = "google" | "bing";
export type SerpChannel = {
  engine: SearchEngine; channelId: string; provider: "direct" | "serpapi" | "dataforseo"; enabled: boolean; configured: boolean;
  domain: string; country: string; language: string;
};
export type MonitoringChannel = Omit<SerpChannel, "configured" | "enabled"> & { frequency: TrackingFrequency; position: number | null };
export type KeywordMonitoring = { keyword: string; enabled: boolean; frequency: TrackingFrequency | null; channels: MonitoringChannel[] };
export type SerpSettings = { revision: number; channels: SerpChannel[] };
export type SerpSample = {
  id: string; day: string; engine: SearchEngine; keyword: string; provider: string; domain: string;
  country: string; language: string; position: number | null; url: string | null; status: string;
  result_count: number | null; checked_at: string | null; error: string | null;
};
export type SerpTrendPoint = Pick<SerpSample, "day" | "engine" | "provider" | "domain" | "country" | "language" | "position" | "status"> & { channel_id: string | null };
export type SerpTrendRange = Readonly<{ from: string; to: string; timeZone: "UTC" }>;
export const serpApi = {
  settings: () => requestService<SerpSettings>("GET", "admin/analytics/serp-settings"),
  save: (settings: Omit<SerpSettings, "channels"> & { channels: (Omit<SerpChannel, "configured" | "enabled"> & { credential?: string })[] }) =>
    requestService<SerpSettings>("PATCH", "admin/analytics/serp-settings", settings),
  summary: () => requestService<{ monitoring: KeywordMonitoring[]; stats: { keyword: string; checks: number; lastSuccessAt: string | null }[]; nextScheduledAt: string | null }>("GET", "admin/analytics/serp-summary"),
  samples: (page: number, pageSize: number, filters: { keyword?: string; exactKeyword?: string; channelId?: string; engine?: string; sortBy?: string; direction?: "asc" | "desc" }) => requestService<{ items: SerpSample[]; trend: SerpTrendPoint[]; trendRange: SerpTrendRange | null; timings: { channelId: string; canCheck: boolean; lastSuccessAt: string | null; nextScheduledAt: string | null }[]; total: number; pageCount: number }>("GET", "admin/analytics/serp-samples", { page, pageSize, ...filters }),
  check: (engine: SearchEngine, keyword: string, channelId: string) => requestService<{ id: string }>("POST", "admin/analytics/serp-check", { engine, keyword, channelId }),
};
