import { defineValidator, type SchemaToolkit } from "../../../common/route/validator.ts";
import { themePropertySchema } from "./property-schema.ts";
import { cmsModuleKinds } from "@service/features/cms/contract/module-kind.ts";
import { cmsVisibilities } from "@service/features/cms/contract/visibility.ts";
import { cmsSyncModes } from "@service/features/cms/contract/sync-mode.ts";

export function themeInstallSchema(s: SchemaToolkit) {
  const property = themePropertySchema(s);
  return s.object({
    site: s.object({
      properties: s.array(property).optional(),
    }).strip().optional(),
    templates: s.array(s.object({
      key: s.string().trim().min(1).max(128),
      instanceKey: s.string().trim().min(1).max(128),
      label: s.string().trim().min(1).max(128),
    }).strip()).max(100).optional(),
    modules: s.array(s.object({
      key: s.string().trim().min(1).max(128),
      name: s.string().trim().min(1).max(128),
      kind: s.enum(cmsModuleKinds).optional(),
      visibility: s.enum(cmsVisibilities).optional(),
      sitemap: s.boolean().optional(),
      view: s.enum(["table", "tree"]).optional(),
      listCreatedAt: s.enum(["asc", "desc"]).optional(),
      categoryLists: s.array(s.object({
        key: s.string().trim().min(1).max(64),
        field: s.string().trim().min(1).max(128),
        includePrimaryParent: s.boolean().optional(),
        includeDescendants: s.boolean().optional(),
      })).optional(),
      parentKey: s.string().trim().min(1).max(128).nullable().optional(),
      routePrefix: s.string().trim().max(255).optional(),
      templateKey: s.string().trim().min(1).max(128).optional(),
      moduleProperties: s.array(property).optional(),
      entryProperties: s.array(property).optional(),
    }).strip()).max(100).optional(),
  }).strip();
}

export const syncValidator = defineValidator((s) => ({
  theme: themeInstallSchema(s),
  sync: s.object({
    siteId: s.string().trim().min(1).max(64).optional(),
    mode: s.enum(cmsSyncModes).optional(),
  }).strip(),
}));
