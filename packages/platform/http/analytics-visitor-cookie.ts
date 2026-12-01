export const analyticsVisitorCookie = { name: "wu_a", path: "/" } as const;
export const scopedAnalyticsVisitorCookie = { name: "wu_a_public", path: "/_/public" } as const;
export const scopedAnalyticsVisitorCookieBinding = "CLOUDFLARE_SCOPED_VISITOR_COOKIE";

export function scopesAnalyticsVisitorCookie(environment: Readonly<Record<string, unknown>>, hostname: string) {
  return environment[scopedAnalyticsVisitorCookieBinding] === "true" &&
    environment.CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN === "https://" + hostname;
}
