import type { ErrorPayload, PagePayload } from "@platform/theme/payload.ts";
import { consentBar, consentChoice, consentPurposes, consentVersion, readString, type ConsentPurpose } from "@platform/theme/refs.ts";
import { consentVisitForMode } from "@platform/http/visit-consent.ts";
import { readPublicDocumentCapture } from "../document-capture.ts";

/** Props for the consent banner. The theme renders these props. */
export type ConsentBannerPolicy = {
  href: string;
  title: string;
};

export type ConsentBannerPurpose = {
  key: ConsentPurpose;
  label: string;
};

export type ConsentBannerProps = {
  title: string;
  description: string;
  policies: readonly ConsentBannerPolicy[];
  accept: string;
  reject: string;
  expand: string;
  collapse: string;
  necessary: string;
  purposes: readonly ConsentBannerPurpose[];
  version: number;
  maxAgeDays: number;
};

export function readConsentBanners(
  payload: PagePayload | ErrorPayload,
  request: Request,
  input: Parameters<typeof readConsentBanner>[1],
) {
  if (!readPublicDocumentCapture(request)?.browserConsentRendered) {
    return [{ mode: undefined, banner: readConsentBanner(payload, input) }];
  }
  return (["opt-in", "opt-out"] as const).map(mode => ({
    mode,
    banner: readConsentBanner({ ...payload, consentVisit: consentVisitForMode(mode, consentVersion(payload.consent)) }, {
      pathname: input.pathname, messages: input.messages,
    }),
  }));
}

/** `undefined` hides the banner on the editor preview path, after a decision, or when the book is not shown here. `decorate` draws the preview copy and still reads policy links and cookie lifetime from the payload. */
export function readConsentBanner(
  payload: PagePayload | ErrorPayload,
  input: Readonly<{
    pathname: string;
    cookie?: string;
    messages?: Readonly<Record<string, unknown>>;
    decorate?: boolean;
  }>,
): ConsentBannerProps | undefined {
  if (!input.decorate && input.pathname === "/_preview_") return undefined;
  const visit = payload.consentVisit;
  if (!input.decorate && !visit) return undefined;
  const version = consentVersion(payload.consent);
  if (!input.decorate && consentChoice(input.cookie, version)) return undefined;
  const messages = input.messages ?? {};
  const optOutDescription = visit?.mode === "opt-out" ? readString(messages.descriptionOptOut).trim() : "";
  const shown = optOutDescription ? { ...messages, description: optOutDescription } : messages;
  const bar = consentBar(payload, shown, input.decorate === true);
  if (!bar) return undefined;
  const purposes = consentPurposes.flatMap((key) => {
    const label = readString(messages[key]);
    return label ? [{ key, label }] : [];
  });
  return {
    title: readString(messages.title),
    description: bar.description,
    policies: bar.policies,
    accept: bar.accept,
    reject: bar.reject || (visit?.mode === "opt-out" ? "Decline Cookies" : ""),
    expand: labeled(messages.expand, "Expand"),
    collapse: labeled(messages.collapse, "Collapse"),
    necessary: readString(messages.necessary),
    purposes,
    version: bar.version,
    maxAgeDays: bar.maxAgeDays,
  };
}

function labeled(value: unknown, fallback: string) {
  return readString(value).trim() || fallback;
}
