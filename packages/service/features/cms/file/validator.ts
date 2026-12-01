import { defineValidator } from "../../../common/route/validator.ts";
import { formatAssetReference } from "../value/index.ts";

export const fileValidator = defineValidator((s) => {
  const content = s.union([
    s.object({
      type: s.literal("text"),
      text: s.string().max(200_000),
    }),
    s.object({
      reference: s.literal(formatAssetReference("file")),
      id: s.string().uuid(),
    }),
    s.object({
      type: s.literal("url"),
      url: s.string().trim().min(1).max(2_048),
    }),
  ]);
  const path = s.string().trim().min(1).max(512);
  return {
    list: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
    }),
    resolve: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      ids: s.array(s.string().uuid()).min(1).max(100),
    }),
    create: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      domainId: s.string().uuid().nullable().optional(),
      path,
      content,
      contentType: s.string().trim().min(1).max(255).nullable().optional(),
    }),
    update: s.object({
      siteFileId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
      domainId: s.string().uuid().nullable().optional(),
      path: path.optional(),
      content: content.optional(),
      contentType: s.string().trim().min(1).max(255).nullable().optional(),
    }),
    delete: s.object({
      siteFileId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
    }),
  };
});
