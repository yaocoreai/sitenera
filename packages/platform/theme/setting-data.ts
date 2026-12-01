import { themeManifest } from "@platform/theme/manifest-registry.ts";
import { themeCatalog } from "./catalog.ts";
import { hasThemePreview } from "./theme-preview.ts";

export function themeSettingData() {
  const { templates: templateSeeds = [], ...manifestFields } = themeManifest();
  const directories = new Set(themeCatalog.templates.map((template) => template.key));
  for (const seed of templateSeeds) {
    if (!directories.has(seed.key)) throw new Error(`Theme template directory is missing: ${seed.key}`);
  }
  return {
    ...themeCatalog,
    ...manifestFields,
    templates: themeCatalog.templates,
    templateSeeds,
    preview: hasThemePreview,
  };
}
