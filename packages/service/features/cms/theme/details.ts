import type { JsonValue } from "@platform/schema/index.ts";
import { projectThemeScope, type ThemeContentScope, type ThemeTranslationCatalog } from "./content-translation.ts";

export function layoutDetailBase(siteId: string, themeId: string) {
  return `cms.layout.${siteId}.${themeId}`;
}

export function templateDetailBase(siteId: string, themeId: string, templateId: string) {
  return `cms.template.${siteId}.${themeId}.${templateId}`;
}

export function templateTranslationPrefix(siteId: string, themeId: string) {
  return `cms.template.${siteId}.${themeId}.`;
}

export function pageDetailBase(siteId: string, moduleId: string, entryId: string) {
  return `cms.module.${siteId}.${moduleId}.page.${entryId}`;
}

export function themeContentTranslation(
  contentJson: string,
  catalog: ThemeTranslationCatalog,
  scope: ThemeContentScope,
): JsonValue {
  const parsed = JSON.parse(contentJson) as JsonValue;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid content");
  }
  return projectThemeScope(parsed, catalog, scope);
}
