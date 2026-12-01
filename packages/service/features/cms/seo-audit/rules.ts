export const productSnippetEligibilityRule = "Review Product snippet eligibility";
export const productSnippetExemptionRule = "Review Product snippet exemption";
export const productSnippetRecommendationsRule = "Review Product snippet recommendations";
export const articleMarkupRule = "Review Article markup";
export const merchantListingRule = "Review Merchant listing markup";

const checkedSchemaTypes = new Set(["Product", "ProductGroup", "BreadcrumbList", "VideoObject", "Article", "NewsArticle", "BlogPosting"]);

export function checksSchemaType(type: string) {
  return checkedSchemaTypes.has(type.replace(/^https?:\/\/schema\.org\//, ""));
}

export const auditRules = [
  "HTTP error",
  "Unexpected redirect",
  "Redirect error",
  "Redirect destination error",
  "Cannot verify redirect destination",
  "Request failed",
  "Unexpected page content type",
  "Unexpected page status",
  "Missing document language",
  "Document language mismatch",
  "Missing image alt attribute",
  "Missing title",
  "Multiple title tags",
  "Duplicate title",
  "Repeated site name in title",
  "Review untranslated page title",
  "Review Organization identity links",
  productSnippetEligibilityRule,
  productSnippetExemptionRule,
  productSnippetRecommendationsRule,
  "Invalid breadcrumb markup",
  "Invalid video markup",
  articleMarkupRule,
  merchantListingRule,
  "Review product sitemap inclusion",
  "Missing description",
  "Multiple description tags",
  "Duplicate description",
  "Description repeats page name",
  "Review description sentence spacing",
  "Review untranslated product name",
  "Missing or empty H1",
  "Multiple H1 headings",
  "Indexing blocked",
  "Search visibility expired",
  "Blocked by robots.txt",
  "Cannot verify robots.txt",
  "Canonical mismatch",
  "Canonical target not 200",
  "Canonical target blocks Google indexing",
  "Cannot verify canonical target",
  "Invalid JSON-LD",
  "Missing configured JSON-LD type",
  "Homepage Organization not configured",
  "Homepage Organization mismatch",
  "Unexpected ItemList",
  "ItemList mismatch",
  "ItemList markup unavailable",
  "Broken internal link",
  "Redirected internal link",
  "Link request failed",
  "Link check limit",
  "Language link mismatch",
  "Cannot verify sitemap hreflang",
  "Missing hreflang self-reference",
  "Hreflang outside audit scope",
  "Hreflang target not 200",
  "Missing hreflang return link",
  "Invalid sitemap",
  "Invalid sitemap hreflang",
  "Invalid image sitemap markup",
  "Invalid video sitemap markup",
  "Invalid mRSS video markup",
  "Duplicate sitemap URL",
  "Missing from sitemap",
  "Unexpected sitemap URL",
  "Page discovery limit",
  "Review title length",
  "Review description length",
  "Review HTML response time",
  "Review single incoming link",
  "Additional findings",
] as const;
export type AuditRule = typeof auditRules[number];

export function isAuditReview(rule: AuditRule) {
  return rule.startsWith("Review ") && rule !== productSnippetEligibilityRule;
}

export function countsAsAuditIssue(rule: AuditRule) {
  return rule !== productSnippetExemptionRule && rule !== productSnippetRecommendationsRule &&
    rule !== articleMarkupRule && rule !== merchantListingRule;
}

export const siteOnlyAuditRules: ReadonlySet<AuditRule> = new Set([
  "Duplicate title",
  "Duplicate description",
  "Review product sitemap inclusion",
  "Invalid sitemap",
  "Invalid sitemap hreflang",
  "Invalid image sitemap markup",
  "Invalid video sitemap markup",
  "Invalid mRSS video markup",
  "Duplicate sitemap URL",
  "Missing from sitemap",
  "Unexpected sitemap URL",
  "Page discovery limit",
  "Review single incoming link",
]);
