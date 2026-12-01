import { siteLocaleRoutings } from "@service/features/cms/contract/locale-routing.ts";
import { cmsCanonicalPolicies } from "../contract/canonical-policy.ts";
import { cmsRedirectStatusCodes } from "../contract/redirect-status.ts";
import { cmsRecordStatuses } from "@service/features/cms/contract/record-status.ts";
import { defineValidator } from "../../../common/route/validator.ts";

export const siteValidator = defineValidator((s) => {
  const status = s.enum(cmsRecordStatuses);
  return {
    icon: s.object({
      color: s.single(s.string().trim().lowercase().pattern("^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$")).optional(),
    }),
    update: s.object({
      expectedRevision: s.integer().min(1),
      domains: s.array(s.object({
        id: s.string().uuid().optional(),
        indexNowFileId: s.string().uuid().nullable().optional(),
        sortOrder: s.integer().min(0).optional(),
        createdAt: s.string().optional(),
        updatedAt: s.string().optional(),
        revision: s.integer().min(1).optional(),
        host: s.string().trim().min(1).max(255),
        defaultLocale: s.string().trim().max(35).nullable().optional(),
        canonicalPolicy: s.enum(cmsCanonicalPolicies),
        redirectTo: s.string().trim().max(2048).nullable().optional(),
        redirectStatusCode: s.enum(cmsRedirectStatusCodes).nullable().optional(),
        recoveryEnabled: s.boolean().optional(),
      })).max(100).optional(),
      remark: s.string().trim().max(500).nullable().optional(),
      supportedLocales: s.array(s.string()).min(1).max(32).optional(),
      localeRouting: s.enum(siteLocaleRoutings).optional(),
      status: status.optional(),
      idempotencyKey: s.string().trim().min(1).max(200).optional(),
    }),
  };
});
