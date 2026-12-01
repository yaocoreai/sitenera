import { cmsRecordStatuses } from "@service/features/cms/contract/record-status.ts";
import { defineValidator } from "../../../common/route/validator.ts";

export const manifestValidator = defineValidator((s) => {
  const templateStatus = s.enum(cmsRecordStatuses);
  return {
    list: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      domainId: s.single(s.string().uuid()).optional(),
      status: s.single(templateStatus).optional(),
    }),
    create: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      domainId: s.string().max(36).nullable().optional(),
      remark: s.string().trim().max(500).nullable().optional(),
      manifestJson: s.unknown(),
      status: templateStatus.optional(),
    }),
    update: s.object({
      templateId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
      domainId: s.string().max(36).nullable().optional(),
      remark: s.string().trim().max(500).nullable().optional(),
      manifestJson: s.unknown().optional(),
      status: templateStatus.optional(),
    }),
    delete: s.object({
      templateId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
    }),
  };
});
