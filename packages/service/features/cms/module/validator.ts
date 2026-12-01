import { cmsRecordStatuses } from "@service/features/cms/contract/record-status.ts";
import { defineValidator } from "../../../common/route/validator.ts";

export const moduleValidator = defineValidator((s) => {
  const moduleStatus = s.enum(cmsRecordStatuses);
  return {
    list: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      keyword: s.single(s.string().trim().max(128)).optional(),
      status: s.single(moduleStatus).optional(),
    }),
  };
});
