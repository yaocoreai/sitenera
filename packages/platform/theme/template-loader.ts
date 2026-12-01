import type { ErrorPayload, PagePayload } from "./payload.ts";
import { themeTemplateSettingKeys } from "./template-settings.ts";
import { themeTemplateDirectory } from "./manifest-registry.ts";
import { indexThemeModules, requireThemeKeys } from "./theme-files.ts";

export type TemplateView = (props: { payload: PagePayload | ErrorPayload }) => unknown;

const modules = import.meta.glob<{ default: TemplateView }>("@theme/templates/*/render.astro", { eager: true });
const views = indexThemeModules(modules, "template render");
const keys = [...views.keys()];
requireThemeKeys(keys, themeTemplateSettingKeys, "template render");

export function hasTemplateView(key: string) {
  return views.has(key);
}

export function loadTemplateView(templateKey: string) {
  return views.get(themeTemplateDirectory(templateKey, keys));
}
