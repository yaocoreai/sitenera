import { createThemeCatalog, type ThemeSettingIssue, type ThemeSettingModule } from "./catalog-data.ts";
import type { LayoutDefinition, SectionSchema } from "./define.ts";
import { templateSettingModules } from "./template-settings.ts";

const layoutModules = import.meta.glob<ThemeSettingModule<LayoutDefinition>>("@theme/layout/setting.ts", { eager: true });
const sectionModules = import.meta.glob<ThemeSettingModule<SectionSchema>>("@theme/sections/*/setting.ts", { eager: true });

export const { themeCatalog, compatibleCatalogContent } = createThemeCatalog(layoutModules, templateSettingModules, sectionModules);
export const themeSectionIssues: readonly ThemeSettingIssue[] = [];
export const themeTemplateIssues: readonly ThemeSettingIssue[] = [];
