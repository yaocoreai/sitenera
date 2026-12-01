import { cmsRecordStatuses } from "@service/features/cms/contract/record-status.ts";
import { defineValidator } from "../../../common/route/validator.ts";

export const fieldValidator = defineValidator((s) => {
  const page = s.single(s.coerce.integer().min(1)).default(1);
  const pageSize = s.single(s.coerce.integer().min(1).max(100)).default(20);
  const status = s.enum(cmsRecordStatuses);
  return {
    fixedRead: s.object({
      ownerType: s.single(s.enum(["site", "siteModule", "siteModuleEntry"])),
      ownerId: s.single(s.string().trim().min(1).max(64)),
      locale: s.single(s.string().trim().max(35)).optional(),
    }),
    fixedSave: s.object({
      ownerType: s.enum(["site", "siteModule", "siteModuleEntry"]),
      ownerId: s.string().trim().min(1).max(64),
      expectedRevision: s.integer().min(1),
      values: s.unknown(),
    }),
    definitionList: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      page,
      pageSize,
      ownerType: s.single(s.string().trim().max(32)).optional(),
      ownerId: s.single(s.string().trim().max(128)).optional(),
      key: s.single(s.string().trim().max(128)).optional(),
      status: s.single(status).optional(),
    }),
  };
});
