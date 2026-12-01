import { themeCatalog } from "@platform/theme/catalog.ts";
import { themeTemplateDirectory } from "@platform/theme/manifest-registry.ts";

const templates = new Map(themeCatalog.templates.map(template => [template.key, template]));
export const themeTemplateSettingKeys = [...templates.keys()];
export const themeSectionSettingKeys: ReadonlySet<string> = new Set(themeCatalog.sections.map(section => section.key));

export function themeTemplateSetting(templateKey: string) {
  return templates.get(themeTemplateDirectory(templateKey, themeTemplateSettingKeys));
}
