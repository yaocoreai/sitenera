import { cmsConsentPurposes } from "../../contract/document-injection.ts";
import { t, msg } from "@admin/common/i18n";
import type { CmsConsent, CmsSite } from "@admin/api/modules/cms-site";

export const cmsConsentQueryKey = (siteId: string) => ["cms", "consent", siteId] as const;

export const CONSENT_MENU_NODE_KEY = "consent-management";
export const CONSENT_UPDATE_ACTION = "consent.update";

export type ConsentSite = CmsSite;
export type ConsentValue = CmsConsent;
export const consentPurposes = cmsConsentPurposes;
export type ConsentPurpose = (typeof consentPurposes)[number];

export const consentPurposeLabels: Record<ConsentPurpose, string> = {
  analytics: msg("Analytics"),
  marketing: msg("Marketing"),
  preferences: msg("Preferences"),
  saleOfData: msg("Sale of data"),
};

export type ConsentPolicyValues = {
  consentPolicy: { reference: string; id: string };
  cookiePolicy: { reference: string; id: string } | null;
  maxAgeDays: number;
};

export const defaultConsent = (): ConsentValue => ({
  consentPolicy: { reference: "module.page", id: "consent" },
  cookiePolicy: { reference: "module.page", id: "cookies" },
  version: 1,
  maxAgeDays: 180,
});

const cmsEntryId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const cmsEntryReference = (value: {
  reference: string;
  id: string;
}): { reference: string; id: string } =>
  cmsEntryId.test(value.id)
    ? { reference: value.reference, id: value.id }
    : { reference: "", id: "" };

export const optionalEntryReference = (value: {
  reference: string;
  id: string;
}): { reference: string; id: string } | null => {
  const reference = cmsEntryReference(value);
  return reference.id ? reference : null;
};

export const toErrorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? t(error.message) : t(fallback);

export function policyValuesFrom(input?: ConsentValue | null): ConsentPolicyValues {
  const consent = input ?? defaultConsent();
  return {
    consentPolicy: cmsEntryReference(consent.consentPolicy),
    cookiePolicy: consent.cookiePolicy ? optionalEntryReference(consent.cookiePolicy) : null,
    maxAgeDays: consent.maxAgeDays,
  };
}

export function consentWithNextVersion(current: ConsentValue): ConsentValue {
  return { ...current, version: current.version + 1 };
}

export function consentWithPolicy(values: ConsentPolicyValues, current: ConsentValue | null): ConsentValue {
  const base = current ?? defaultConsent();
  return {
    consentPolicy: values.consentPolicy,
    ...(values.cookiePolicy ? { cookiePolicy: values.cookiePolicy } : {}),
    version: base.version,
    maxAgeDays: values.maxAgeDays,
  };
}
