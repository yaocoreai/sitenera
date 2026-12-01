import { relative, resolve, sep } from "node:path";

import type { Plugin } from "vite";

import { applyEdits, extract, messageComponent } from "./extract.ts";
import { sceneChecksum } from "./hash.ts";
import { buildManifest, isScannable, mayUseText, scanDirectory, scanFile } from "./scan.ts";
import { sceneKey, type SceneDescriptions } from "./scene.ts";

export const manifestModuleId = "virtual:i18n-manifest";
const resolvedManifestId = `\0${manifestModuleId}`;

export type I18nPluginOptions = Readonly<{
  root: string;
  descriptions: SceneDescriptions;
  runtime: string;
  skip?: (relativePath: string) => boolean;
}>;

export function i18nPlugin(options: I18nPluginOptions): Plugin {
  const root = resolve(options.root);
  const scan = { root, descriptions: options.descriptions, ...(options.skip ? { skip: options.skip } : {}) };
  const files = new Map<string, Readonly<Record<string, string>>>();
  let building = false;

  return {
    name: "sitenera-i18n",
    enforce: "pre",
    configResolved(config) {
      building = config.command === "build";
    },
    async hotUpdate({ file, modules, read, type }) {
      if (this.environment.name !== "client" || !file.startsWith(root + sep)) return;
      const path = relative(root, file).split(sep).join("/");
      if (!isScannable(path, options.skip)) return;
      const code = type === "delete" ? "" : await read();
      const scanned = mayUseText(code) ? scanFile(file, code, scan) : undefined;
      for (const problem of scanned?.problems ?? []) this.warn(`${problem.file}:${problem.line} ${problem.message}`);
      const texts = scanned?.texts;
      const next = texts && Object.keys(texts).length > 0 ? texts : undefined;
      if (JSON.stringify(files.get(path)) === JSON.stringify(next)) return;
      if (next) files.set(path, next);
      else files.delete(path);
      const manifest = this.environment.moduleGraph.getModuleById(resolvedManifestId);
      if (manifest) return [...new Set([...modules, manifest])];
    },
    buildStart() {
      files.clear();
      const scanned = scanDirectory(scan);
      for (const scene of Object.values(scanned.manifest.scenes)) files.set(scene.file, scene.texts);
      for (const problem of scanned.problems) {
        const message = `${problem.file}:${problem.line} ${problem.message}`;
        if (building) this.error(message);
        else this.warn(message);
      }
    },
    resolveId(id) {
      return id === manifestModuleId ? resolvedManifestId : undefined;
    },
    load(id) {
      if (id !== resolvedManifestId) return undefined;
      const built = buildManifest(files, options.descriptions);
      for (const problem of built.problems) this.warn(`${problem.file} ${problem.message}`);
      const scenes = Object.fromEntries(
        Object.entries(built.manifest.scenes).map(([key, scene]) => [key, { context: scene.context, texts: scene.texts, checksum: sceneChecksum(scene.texts) }]),
      );
      return `export default ${JSON.stringify(scenes)};`;
    },
    transform(code, id) {
      const file = id.split("?")[0]!;
      if (!file.startsWith(root + sep)) return undefined;
      const path = relative(root, file).split(sep).join("/");
      if (!isScannable(path, options.skip)) return undefined;
      const key = sceneKey(path);
      const routeMetadata = path.includes("/pages/") && path.endsWith(".tsx")
        ? `\nexport const adminI18nScene = ${JSON.stringify(key)};\n`
        : "";
      const edits = mayUseText(code) ? extract(file, code, key).edits : [];
      if (edits.length === 0 && !routeMetadata) return undefined;
      const header = edits.some(({ replacement }) => replacement.startsWith(`<${messageComponent} `))
        ? `import { MessageText as ${messageComponent} } from ${JSON.stringify(options.runtime)};\n`
        : "";
      return { code: header + applyEdits(code, edits) + routeMetadata, map: null };
    },
  };
}
