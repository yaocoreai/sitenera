export const cmsAnalyticsConsentRequirements = ["required", "exempt"] as const;
export type CmsAnalyticsConsentRequirement = (typeof cmsAnalyticsConsentRequirements)[number];

export function isCmsAnalyticsConsentRequirement(value: unknown): value is CmsAnalyticsConsentRequirement {
  return typeof value === "string" && (cmsAnalyticsConsentRequirements as readonly string[]).includes(value);
}
