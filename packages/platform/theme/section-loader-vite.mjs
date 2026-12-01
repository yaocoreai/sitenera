import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { transform } from "lightningcss";

const loader = resolve(import.meta.dirname, "section-loader.ts");
const devLoader = resolve(import.meta.dirname, "section-loader-dev.ts");

/** @returns {import("vite").Plugin} */
export function minifySectionStyles() {
  return {
    name: "minify-section-styles",
    apply: "build",
    enforce: "pre",
    load(id) {
      const [filename, query] = id.split("?");
      if (!filename.endsWith(".css") || !new URLSearchParams(query).has("section-css")) return;
      this.addWatchFile(filename);
      const source = readFileSync(filename);
      try {
        const { code } = transform({ filename, code: source, minify: true });
        if (code.byteLength < source.byteLength) {
          const css = code.toString().replace(/<\/style/gi, "<\\/style");
          return `export default ${JSON.stringify(css)};`;
        }
      } catch {
        return null;
      }
    },
  };
}

/** @param {string} [themeDirectory] @returns {import("vite").Plugin} */
export function devSectionLoader(themeDirectory) {
  return {
    name: "dev-section-loader",
    apply: "serve",
    enforce: "pre",
    config: () => themeDirectory ? {
      define: { __SITENERA_THEME_SECTIONS_DIR__: JSON.stringify(resolve(themeDirectory, "sections")) },
    } : undefined,
    transform(_code, id) {
      if (id.split("?")[0] !== loader) return null;
      this.addWatchFile(devLoader);
      return { code: readFileSync(devLoader, "utf8"), map: null };
    },
  };
}
