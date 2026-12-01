import type { TemplateView } from "@platform/theme/template-loader.ts";
import { themeTemplateDirectory } from "@platform/theme/manifest-registry.ts";
import { themeFolderKey } from "@platform/theme/theme-files.ts";

const modules = import.meta.glob<TemplateView>("@theme/templates/*/render.astro", { import: "default" });
const views = new Map(Object.entries(modules).map(([file, load]) => [themeFolderKey(file), load]));
const keys = [...views.keys()];

export function hasTemplateView(key: string) {
  return views.has(key);
}

export function loadTemplateView(templateKey: string) {
  return views.get(themeTemplateDirectory(templateKey, keys))?.();
}
