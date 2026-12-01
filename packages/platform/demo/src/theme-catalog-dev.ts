import { createThemeCatalog, requireSectionSchema, type ThemeSettingIssue, type ThemeSettingModule } from "@platform/theme/catalog-data.ts";
import { requireTemplateSchema, type LayoutDefinition } from "@platform/theme/define.ts";
import { themeFolderKey } from "@platform/theme/theme-files.ts";

const layoutModules = import.meta.glob<ThemeSettingModule<LayoutDefinition>>("@theme/layout/setting.ts", { eager: true });
const templateLoaders = import.meta.glob<ThemeSettingModule<unknown>>("@theme/templates/*/setting.ts");
const sectionLoaders = import.meta.glob<ThemeSettingModule<unknown>>("@theme/sections/*/setting.ts");

const [templates, sections] = await Promise.all([
  loadSettings(templateLoaders, requireTemplateSchema),
  loadSettings(sectionLoaders, requireSectionSchema),
]);
export const themeTemplateIssues = templates.issues;
export const themeSectionIssues = sections.issues;
export const { themeCatalog, compatibleCatalogContent } = createThemeCatalog(layoutModules, templates.modules, sections.modules);

async function loadSettings(
  loaders: Record<string, () => Promise<ThemeSettingModule<unknown>>>,
  validate: (value: unknown) => void,
) {
  const results = await Promise.all(Object.entries(loaders).map(async ([file, load]) => {
    try {
      const module = await load();
      validate(module.default);
      return { file, module };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { file, issue: { key: themeFolderKey(file), file, message } satisfies ThemeSettingIssue };
    }
  }));
  return {
    modules: Object.fromEntries(results.flatMap(({ file, module }) => module ? [[file, module]] : [])),
    issues: results.flatMap(({ issue }) => issue ? [issue] : []),
  };
}
