import type { ThemeSettingModule } from "./catalog-data.ts";
import { requireTemplateSchema, type TemplateSchema } from "./define.ts";
import { indexThemeModules } from "./theme-files.ts";
import { themeTemplateDirectory } from "./manifest-registry.ts";

export const templateSettingModules = import.meta.glob<ThemeSettingModule<TemplateSchema>>("@theme/templates/*/setting.ts", { eager: true });
const settings = indexThemeModules(templateSettingModules, "template setting");
for (const [path, module] of Object.entries(templateSettingModules)) requireTemplateSchema(module.default, path);

export const themeTemplateSettingKeys = [...settings.keys()];

export function themeTemplateSetting(templateKey: string) {
  return settings.get(themeTemplateDirectory(templateKey, themeTemplateSettingKeys));
}
