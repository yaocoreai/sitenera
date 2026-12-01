import { defineValidator } from "../../../common/route/validator.ts";

export const seoValidator = defineValidator((s) => {
  return {
    siteUpdate: s.object({
      expectedRevision: s.integer().min(1),
      content: s.unknown(),
      robotsTxt: s.string().min(1).max(8000),
    }),
    moduleSave: s.object({
      moduleId: s.string().uuid(),
      includeInSitemap: s.boolean().optional(),
      productSnippetCheck: s.boolean().optional(),
      content: s.unknown().nullable().optional(),
    }),
    pageRead: s.object({
      pageId: s.single(s.string().uuid()),
    }),
    landingDiagnostics: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)),
      host: s.single(s.string().trim().min(1).max(255)),
      path: s.single(s.string().trim().min(1).max(2048)),
    }),
    pageSave: s.object({
      pageId: s.string().uuid(),
      includeInSitemap: s.boolean(),
      noindex: s.boolean(),
      content: s.unknown().nullable().optional(),
    }),
    localeList: s.object({
      pageId: s.single(s.string().uuid()),
    }),
    localeGenerate: s.object({
      pageId: s.string().uuid(),
      locales: s.array(s.string().trim().min(1).max(35)).max(32).optional(),
    }),
    localeSave: s.object({
      pageId: s.string().uuid(),
      locale: s.string().trim().min(1).max(35),
      title: s.string().trim().max(512).nullable().optional(),
      description: s.string().trim().max(2000).nullable().optional(),
      keywords: s.string().trim().max(500).nullable().optional(),
      image: s.unknown().nullable().optional(),
      noindex: s.boolean().optional(),
    }),
  };
});
