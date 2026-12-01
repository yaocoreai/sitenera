import { compatibleThemeContent } from "./compatible.ts";
import { themeTemplateDirectory } from "./manifest-registry.ts";
import { requireTemplateSchema, type LayoutDefinition, type SectionSchema } from "./define.ts";
import { indexThemeCompatible, indexThemeModules } from "./theme-files.ts";

export type ThemeSettingModule<T> = {
  default: T;
  compatible?: (content: Record<string, unknown>) => Record<string, unknown>;
};

export type ThemeSettingIssue = Readonly<{ key: string; file: string; message: string }>;

export function requireSectionSchema(value: unknown, file?: string): asserts value is SectionSchema {
  const schema = value as Partial<SectionSchema> | undefined;
  if (schema?.type !== "section" || typeof schema.label !== "string"
    || !Array.isArray(schema.settings) || !Array.isArray(schema.groups) || !schema.groups.length) {
    const message = "Expected a default export from defineSection().";
    throw new Error(file ? `${file}: ${message}` : message);
  }
}

export function createThemeCatalog(
  layoutModules: Record<string, ThemeSettingModule<LayoutDefinition>>,
  templateModules: Record<string, ThemeSettingModule<unknown>>,
  sectionModules: Record<string, ThemeSettingModule<unknown>>,
) {
  const layout = indexThemeModules(layoutModules, "layout setting").get("layout");
  if (!layout) throw new Error("Theme layout is missing setting.ts");

  const templateDefinitions = Object.fromEntries(Object.entries(templateModules).map(([file, module]) => {
    const definition = module.default;
    requireTemplateSchema(definition, file);
    return [file, { default: definition }] as const;
  }));
  const templateSettings = indexThemeModules(templateDefinitions, "template setting");
  const sectionDefinitions = Object.fromEntries(Object.entries(sectionModules).map(([file, module]) => {
    const definition = module.default;
    requireSectionSchema(definition, file);
    return [file, { default: definition }] as const;
  }));
  const sectionSettings = indexThemeModules(sectionDefinitions, "section setting");
  const themeCatalog = {
    layout: { ...layout, key: "layout" },
    templates: [...templateSettings.entries()]
      .map(([key, definition]) => ({ ...definition, key }))
      .sort((left, right) => left.key.localeCompare(right.key)),
    sections: [...sectionSettings.entries()]
      .map(([key, definition]) => ({ ...definition, key }))
      .sort((left, right) => left.key.localeCompare(right.key)),
  };
  const themeCompatible = {
    layout: indexThemeCompatible(layoutModules).get("layout"),
    templates: indexThemeCompatible(templateModules),
    sections: indexThemeCompatible(sectionModules),
  };

  return {
    themeCatalog,
    compatibleCatalogContent(type: string, key: string, content: unknown) {
      const directory = type === "template" ? themeTemplateDirectory(key, [...themeCompatible.templates.keys()]) : key;
      return compatibleThemeContent(type, directory, content, themeCompatible);
    },
  };
}
