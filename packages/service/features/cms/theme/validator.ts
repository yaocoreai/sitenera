import { cmsEditorPermissions } from "@service/features/cms/contract/editor-permission.ts";
import { defineValidator } from "../../../common/route/validator.ts";

export const themeValidator = defineValidator((s) => {
  return {
    validateBinding: s.object({ expression: s.string().trim().min(1).max(8192) }),
    list: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
    }).strip(),
    publish: s.object({
      themeId: s.string().uuid(),
    }),
    staticDocument: s.object({
      url: s.string().trim().min(1).max(2048),
      operation: s.enum(["status", "rollback", "disable", "restore"]),
      expectedRevision: s.string().uuid().nullable().optional(),
    }),
    copy: s.object({
      themeId: s.string().uuid(),
    }),
    read: s.object({
      themeId: s.single(s.string().uuid()),
    }),
    update: s.object({
      themeId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
      name: s.string().trim().min(1).max(128).optional(),
      contentJson: s.string().trim().min(2).optional(),
      translationJson: s.string().trim().min(2).optional(),
    }),
    remove: s.object({
      themeId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
    }),
    templateList: s.object({
      themeId: s.single(s.string().uuid()),
      page: s.single(s.coerce.integer().min(1)).default(1),
      pageSize: s.single(s.coerce.integer().min(1).max(9999)).default(20),
      content: s.single(s.coerce.boolean()).default(true),
    }).strip(),
    templateRead: s.object({
      templateId: s.single(s.string().uuid()),
    }),
    templateCreate: s.object({
      themeId: s.string().uuid(),
      baseTemplateKey: s.string().trim().min(1).max(121),
      name: s.string().trim().min(1).max(128),
      contentJson: s.string().trim().min(2).optional(),
      sourceTemplateId: s.string().uuid(),
    }),
    templateUpdate: s.object({
      templateId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
      name: s.string().trim().min(1).max(128).optional(),
      contentJson: s.string().trim().min(2).optional(),
      translationJson: s.string().trim().min(2).optional(),
    }),
    templateDelete: s.object({
      templateId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
    }),
    pageRead: s.object({
      pageId: s.single(s.string().uuid()),
    }),
    pageUpdate: s.object({
      pageId: s.string().uuid(),
      entryId: s.string().uuid(),
      expectedRevision: s.integer().min(1),
      contentJson: s.string().trim().min(2),
      translationJson: s.string().trim().min(2).optional(),
    }),
    pageLocaleList: s.object({
      pageId: s.single(s.string().uuid()),
    }),
    pageLocaleCreate: s.object({
      pageId: s.string().uuid(),
      locale: s.string().trim().min(1).max(35),
    }),
    pageLocaleRead: s.object({
      pageId: s.single(s.string().uuid()),
      locale: s.single(s.string().trim().min(1).max(35)),
    }),
    pageLocaleSave: s.object({
      pageId: s.string().uuid(),
      locale: s.string().trim().min(1).max(35),
      expectedRevision: s.integer().min(1),
      expectedTemplateKey: s.string().trim().min(1).max(128).optional(),
      contentJson: s.string().trim().min(2),
    }),
    pageLocaleDelete: s.object({
      pageId: s.string().uuid(),
      locale: s.string().trim().min(1).max(35),
      expectedRevision: s.integer().min(1),
    }),
    previewTicket: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      themeId: s.string().uuid(),
      path: s.string().trim().min(1).max(2048),
      locale: s.string().trim().min(1).max(35).optional(),
    }),
    issue: s.object({
      webOrigin: s.string().trim().min(1).max(2048),
      expiresInSeconds: s.integer().min(60).max(86_400),
    }),
    verify: s.object({
      ticket: s.single(s.string().trim().min(1).max(512)),
      permission: s.single(s.enum(cmsEditorPermissions)),
      webOrigin: s.single(s.string().trim().min(1).max(2048)),
    }),
  };
});
