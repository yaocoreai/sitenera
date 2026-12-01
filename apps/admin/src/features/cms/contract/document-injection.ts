export const cmsDocumentInjectionPlacements = ["head-start", "head-end", "body-start", "body-end"] as const;
export type CmsDocumentInjectionPlacement = (typeof cmsDocumentInjectionPlacements)[number];

export const cmsConsentPurposes = ["analytics", "marketing", "preferences", "saleOfData"] as const;
export type CmsConsentPurpose = (typeof cmsConsentPurposes)[number];

export const cmsInjectionStatuses = ["active", "disabled"] as const;
export type CmsInjectionStatus = (typeof cmsInjectionStatuses)[number];
