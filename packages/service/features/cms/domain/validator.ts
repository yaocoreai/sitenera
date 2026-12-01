import { cmsCanonicalPolicies } from "@service/features/cms/contract/canonical-policy.ts";
import { cmsRedirectStatusCodes } from "@service/features/cms/contract/redirect-status.ts";
import { defineValidator } from "../../../common/route/validator.ts";

export const domainValidator = defineValidator((s) => {
  const page = s.single(s.coerce.integer().min(1)).default(1);
  const pageSize = s.single(s.coerce.integer().min(1).max(100)).default(20);
  const policy = s.enum(cmsCanonicalPolicies);
  return {
    list: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      page,
      pageSize,
      keyword: s.single(s.string().trim().max(255)).optional(),
      canonicalPolicy: s.single(policy).optional(),
    }),
    create: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      host: s.string().trim().min(1).max(255),
      defaultLocale: s.string().trim().max(35).nullable().optional(),
      canonicalPolicy: policy.optional(),
      redirectTo: s.string().trim().max(2048).nullable().optional(),
      redirectStatusCode: s.enum(cmsRedirectStatusCodes).nullable().optional(),
      recoveryEnabled: s.boolean().optional(),
      indexNowFileId: s.string().uuid().nullable().optional(),
    }),
    update: s.object({
      domainId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
      host: s.string().trim().min(1).max(255).optional(),
      defaultLocale: s.string().trim().max(35).nullable().optional(),
      canonicalPolicy: policy.optional(),
      redirectTo: s.string().trim().max(2048).nullable().optional(),
      redirectStatusCode: s.enum(cmsRedirectStatusCodes).nullable().optional(),
      recoveryEnabled: s.boolean().optional(),
      indexNowFileId: s.string().uuid().nullable().optional(),
    }),
    delete: s.object({
      domainId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
    }),
    reorder: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      ids: s.array(s.string().uuid()).min(1).max(100),
    }),
    indexNow: s.object({
      domainIds: s.array(s.string().uuid()).min(1).max(100),
    }),
  };
});
