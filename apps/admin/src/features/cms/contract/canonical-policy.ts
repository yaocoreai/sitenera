export const cmsCanonicalPolicies = ["alias", "independent"] as const;

export type CmsCanonicalPolicy = (typeof cmsCanonicalPolicies)[number];

const canonicalPolicyFacts = {
  alias: { publishes: false, redirects: true },
  independent: { publishes: true, redirects: false },
} satisfies Record<CmsCanonicalPolicy, { publishes: boolean; redirects: boolean }>;

export function cmsCanonicalPolicy(value: unknown): CmsCanonicalPolicy | undefined {
  return typeof value === "string" && (cmsCanonicalPolicies as readonly string[]).includes(value) ? value as CmsCanonicalPolicy : undefined;
}

export function canonicalPolicyPublishes(policy: CmsCanonicalPolicy) {
  return canonicalPolicyFacts[policy].publishes;
}

export function canonicalPolicyRedirects(policy: CmsCanonicalPolicy) {
  return canonicalPolicyFacts[policy].redirects;
}

export function canonicalPolicyPublishesValue(value: unknown) {
  const policy = cmsCanonicalPolicy(value);
  return policy ? canonicalPolicyPublishes(policy) : false;
}

export function canonicalPolicyRedirectsValue(value: unknown) {
  const policy = cmsCanonicalPolicy(value);
  return policy ? canonicalPolicyRedirects(policy) : false;
}

export function canonicalPolicyCountsIndependent(value: unknown) {
  const policy = cmsCanonicalPolicy(value);
  return !policy || canonicalPolicyPublishes(policy);
}
