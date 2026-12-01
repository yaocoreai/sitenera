import type { ManifestTemplate } from "./manifest.ts";
import { resolveThemeTemplateKey } from "./theme-files.ts";

export type ThemeManifestSource = {
  package: { name: string };
  modules?: readonly {
    key: string;
    templateKey?: string;
    entryProperties?: readonly { summary?: string; key: string }[];
  }[];
  site: { properties?: readonly { summary?: string; key: string }[] };
  templates?: readonly ManifestTemplate[];
};

const registryKey = Symbol.for("sitenera.theme.manifest");
const registry = globalThis as typeof globalThis & { [registryKey]?: ThemeManifestSource };

export function registerThemeManifest(manifest: ThemeManifestSource) {
  registry[registryKey] = manifest;
}

export function themeManifest(): ThemeManifestSource {
  const manifest = registry[registryKey];
  if (!manifest) throw new Error("Theme manifest is not registered");
  return manifest;
}


export function themeTemplateDirectory(templateKey: string, catalogKeys: readonly string[]) {
  return resolveThemeTemplateKey(templateKey, catalogKeys, registry[registryKey]?.templates);
}
