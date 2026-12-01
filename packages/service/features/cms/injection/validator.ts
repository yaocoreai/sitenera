import { cmsConsentPurposes, cmsDocumentInjectionPlacements, cmsInjectionStatuses } from "@service/features/cms/contract/document-injection.ts";
import { defineValidator } from "../../../common/route/validator.ts";

export const injectionValidator = defineValidator((s) => {
  const snippet = s.object({
    placement: s.enum(cmsDocumentInjectionPlacements),
    code: s.string().min(1).max(200_000),
    sandbox: s.boolean().optional(),
  });
  const subscription = s.object({
    code: s.string().min(1).max(200_000),
  });
  const consent = s.array(s.enum(cmsConsentPurposes)).max(4);
  const injectionStatus = s.enum(cmsInjectionStatuses);
  return {
    list: s.object({ siteId: s.single(s.string().trim().min(1).max(64)).optional() }),
    get: s.object({ injectionId: s.single(s.string().uuid()) }),
    create: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      domainId: s.string().max(36).nullable().optional(),
      remark: s.string().trim().max(500).nullable().optional(),
      snippets: s.array(snippet).min(1).max(16),
      subscriptions: s.array(subscription).max(16).optional(),
      requiredConsent: consent,
      status: injectionStatus.optional(),
      sortOrder: s.integer().optional(),
    }),
    update: s.object({
      injectionId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
      domainId: s.string().max(36).nullable().optional(),
      remark: s.string().trim().max(500).nullable().optional(),
      snippets: s.array(snippet).min(1).max(16).optional(),
      subscriptions: s.array(subscription).max(16).optional(),
      requiredConsent: consent.optional(),
      status: injectionStatus.optional(),
      sortOrder: s.integer().optional(),
    }),
    delete: s.object({
      injectionId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
    }),
  };
});
