import { readString } from "../refs.ts";

const consentMessageKeys = {
  title: "consent.title",
  description: "consent.description",
  descriptionOptOut: "consent.descriptionOptOut",
  acceptAll: "consent.acceptAll",
  rejectOptional: "consent.rejectOptional",
  expand: "consent.expand",
  collapse: "consent.collapse",
  consentPolicyTitle: "consent.policy",
  cookiePolicyTitle: "consent.cookies",
  necessary: "consent.necessary",
  analytics: "consent.analytics",
  marketing: "consent.marketing",
  preferences: "consent.preferences",
  saleOfData: "consent.saleOfData",
} as const;

export function consentMessages(
  source: Readonly<Record<string, unknown>>,
  defaults: Readonly<Record<string, unknown>> = {},
) {
  return Object.fromEntries(
    Object.entries(consentMessageKeys).map(([name, key]) => [name, messageText(source, defaults, key)]),
  );
}

function messageText(
  source: Readonly<Record<string, unknown>>,
  defaults: Readonly<Record<string, unknown>>,
  key: string,
) {
  if (typeof source[key] === "string") return readString(source[key]);
  return readString(defaults[key]);
}
