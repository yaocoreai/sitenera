import { cmsConsentPurposes, cmsDocumentInjectionPlacements, cmsInjectionStatuses, type CmsConsentPurpose, type CmsDocumentInjectionPlacement, type CmsInjectionStatus } from "../../contract/document-injection.ts";
import { normalizeSnippet } from "./normalize-snippet";
import type { CmsDocumentInjection } from "@admin/api/modules/cms-injection";
import type { FormArrayControlProps } from "@admin/common/form/types";
import type { CmsSite } from "../../site/site-state";
import { t, msg } from "@admin/common/i18n";


export const INJECTIONS_MENU_NODE_KEY = "injections-management";
export const DOCUMENT_INJECTION_CREATE_ACTION = "injection.create";
export const DOCUMENT_INJECTION_UPDATE_ACTION = "injection.update";
export const DOCUMENT_INJECTION_DELETE_ACTION = "injection.delete";
export const SITE_WIDE_SCOPE = "__site_wide__";
export const DOCUMENT_INJECTION_SNIPPET_LIMIT = 16;
export const DOCUMENT_INJECTION_PLACEMENTS = cmsDocumentInjectionPlacements;

export type DocumentInjectionSite = CmsSite;
export type DocumentInjection = CmsDocumentInjection;
export type DocumentInjectionPlacement = CmsDocumentInjectionPlacement;
export type DocumentInjectionSnippetValue = {
  placement: DocumentInjectionPlacement;
  code: string;
  sandbox: boolean;
};
export type DocumentInjectionSubscriptionValue = {
  code: string;
};
export type ConsentPurpose = CmsConsentPurpose;
type ConsentPurposeMatchesApi = DocumentInjection["requiredConsent"][number] extends ConsentPurpose
  ? ConsentPurpose extends DocumentInjection["requiredConsent"][number] ? true : never
  : never;
type PlacementMatchesApi = DocumentInjection["snippets"][number]["placement"] extends DocumentInjectionPlacement
  ? DocumentInjectionPlacement extends DocumentInjection["snippets"][number]["placement"] ? true : never
  : never;
type StatusMatchesApi = DocumentInjection["status"] extends CmsInjectionStatus
  ? CmsInjectionStatus extends DocumentInjection["status"] ? true : never
  : never;
const consentPurposeMatchesApi: ConsentPurposeMatchesApi = true;
const placementMatchesApi: PlacementMatchesApi = true;
const statusMatchesApi: StatusMatchesApi = true;
void consentPurposeMatchesApi;
void placementMatchesApi;
void statusMatchesApi;

export type DocumentInjectionFormValues = {
  domainId: string;
  remark: string;
  snippets: DocumentInjectionSnippetValue[];
  subscriptions: DocumentInjectionSubscriptionValue[];
  requiredConsent: ConsentPurpose[];
  status: CmsInjectionStatus;
};

export type DocumentInjectionCreatePayload = Readonly<{
  domainId?: string;
  remark?: string | null;
  snippets: DocumentInjectionSnippetValue[];
  subscriptions: DocumentInjectionSubscriptionValue[];
  requiredConsent: ConsentPurpose[];
  status?: CmsInjectionStatus;
  sortOrder?: number;
}>;

export type DocumentInjectionUpdatePayload = Readonly<{
  expectedRevision: number;
  domainId?: string;
  remark?: string | null;
  snippets?: DocumentInjectionSnippetValue[];
  subscriptions?: DocumentInjectionSubscriptionValue[];
  requiredConsent?: ConsentPurpose[];
  status?: CmsInjectionStatus;
  sortOrder?: number;
}>;
export const consentPurposes: readonly ConsentPurpose[] = cmsConsentPurposes;
export const injectionStatuses = cmsInjectionStatuses;
export const consentPurposeLabels: Record<ConsentPurpose, string> = {
  analytics: msg("Analytics"),
  marketing: msg("Marketing"),
  preferences: msg("Preferences"),
  saleOfData: msg("Sale of data"),
};

export const injectionsQueryKey = (siteId: string) =>
  ["cms", "injections", siteId] as const;

export const forbiddenInjectionCode = (value: string) => {
  // Block comments can sit between tokens (`document./*x*/write`); strip before matching.
  // Line comments stay in-source so protocol-relative URLs (`//cdn...`) are not destroyed;
  // the write/with patterns allow `//...\\n` gaps instead.
  const code = value.replace(/\/\*[\s\S]*?\*\//g, " ");
  return (
    /<\/?(?:html|head|body)(?![a-z])/i.test(code) ||
    /document(?:\s|\/\/[^\n]*\n)*(?:\?\.|\.)(?:\s|\/\/[^\n]*\n)*write(?:ln)?\b/i.test(code) ||
    /document(?:\s|\/\/[^\n]*\n)*(?:\?\.(?:\s|\/\/[^\n]*\n)*)?\[(?:\s|\/\/[^\n]*\n)*['"`]write(?:ln)?['"`](?:\s|\/\/[^\n]*\n)*\]/i.test(
      code,
    ) ||
    /\bwith(?:\s|\/\/[^\n]*\n)*\(/i.test(code)
  );
};

export const normalizeSnippetCode = (value: string) => normalizeSnippet(value, forbiddenInjectionCode);

export const forbiddenSubscriptionCode = (value: string) =>
  forbiddenInjectionCode(value) ||
  /<script/i.test(value) ||
  /<\/script/i.test(value);

export function createEmptySnippet(
  placement: DocumentInjectionPlacement = "body-end",
): DocumentInjectionSnippetValue {
  return { placement, code: "", sandbox: false };
}

export function createEmptySubscription(): DocumentInjectionSubscriptionValue {
  return { code: "" };
}

export function snippetPlacementSummary(item: DocumentInjection) {
  return [...new Set((item.snippets ?? []).map((snippet) => snippet.placement))].join(
    ", ",
  );
}

export function createSnippetArrayProps(): FormArrayControlProps<DocumentInjectionFormValues> {
  return {
    columns: 1,
    sortable: true,
    limit: DOCUMENT_INJECTION_SNIPPET_LIMIT,
    itemLabel: msg("Snippet"),
    addActionLabel: msg("Add snippet"),
    emptyStateText: msg("Add at least one snippet."),
    defaultValue: () => createEmptySnippet(),
    fields: [
      {
        name: "placement",
        label: msg("Placement"),
        type: "select",
        required: true,
        options: DOCUMENT_INJECTION_PLACEMENTS.map((value) => ({
          label: value,
          value,
        })),
      },
      {
        name: "sandbox",
        label: msg("Sandboxed pixel"),
        type: "switch",
        description: msg("Run this snippet in an opaque iframe. It can use cms.subscribe and cms.event, and cannot read the parent page."),
      },
      {
        name: "code",
        label: msg("HTML / script code"),
        type: "code",
        required: true,
        props: {
          language: "html",
          minHeight: 240,
          wordWrap: true,
        },
      },
    ],
    summary: (value, _values, index) => ({
      title:
        typeof value.placement === "string" && value.placement
          ? value.placement
          : t("Snippet {number}", { number: index + 1 }),
      description:
        typeof value.code === "string" && value.code.trim()
          ? value.code.trim().slice(0, 80)
          : msg("Empty snippet"),
    }),
  };
}

export function createSubscriptionArrayProps(): FormArrayControlProps<DocumentInjectionFormValues> {
  return {
    columns: 1,
    sortable: true,
    limit: DOCUMENT_INJECTION_SNIPPET_LIMIT,
    itemLabel: msg("Subscription"),
    addActionLabel: msg("Add subscription"),
    emptyStateText: msg("Optional. Register cms.subscribe handlers after the cms kernel; they run when matching events fire."),
    defaultValue: () => createEmptySubscription(),
    fields: [
      {
        name: "code",
        label: msg("Subscription code"),
        type: "code",
        required: true,
        props: {
          language: "javascript",
          minHeight: 180,
          wordWrap: true,
        },
      },
    ],
    summary: (value, _values, index) => ({
      title: t("Subscription {number}", { number: index + 1 }),
      description:
        typeof value.code === "string" && value.code.trim()
          ? value.code.trim().slice(0, 80)
          : msg("Empty subscription"),
    }),
  };
}

export function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? t(error.message) : t(fallback);
}
