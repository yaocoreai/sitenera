import { cmsRedirectStatusCodes } from "@service/features/cms/contract/redirect-status.ts";
import { defineValidator } from "../../../common/route/validator.ts";

export const redirectValidator = defineValidator((s) => {
  const page = s.single(s.coerce.integer().min(1)).default(1);
  const pageSize = s.single(s.coerce.integer().min(1).max(100)).default(20);
  const statusCode = s.enum(cmsRedirectStatusCodes);
  const fromPath = s.string().trim().min(1).max(686);
  const toPath = s.string().trim().min(1).max(2048);
  const host = s.string().trim().max(255).nullable();
  return {
    list: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      page,
      pageSize,
      host: s.single(s.string().trim().min(1).max(255)).optional(),
      fromPath: s.single(fromPath).optional(),
    }),
    create: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      host: host.optional(),
      fromPath,
      toPath,
      statusCode: statusCode.optional(),
      remark: s.string().trim().max(500).nullable().optional(),
    }),
    update: s.object({
      redirectId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
      host: host.optional(),
      fromPath: fromPath.optional(),
      toPath: toPath.optional(),
      statusCode: statusCode.optional(),
      remark: s.string().trim().max(500).nullable().optional(),
    }),
    delete: s.object({
      redirectId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
    }),
  };
});
