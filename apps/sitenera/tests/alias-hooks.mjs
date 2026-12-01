import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mapThemeSpecifier, readThemeDirectoryName } from "../../../packages/platform/environment/theme-directory.mjs";

const packagesRoot = new URL("../../../packages/", import.meta.url);
const adminRoot = new URL("../../admin/src/", import.meta.url);
const webRoot = new URL("../src/", import.meta.url);
const packageRoots = [
  ["@platform/", new URL("../../../packages/platform/", import.meta.url)],
  ["@service/", new URL("../../../packages/service/", import.meta.url)],
  ["@sitenera/", webRoot],
];

function fileExists(url) {
  try {
    return existsSync(fileURLToPath(url));
  } catch {
    return false;
  }
}

function withSourceExtension(specifier, root) {
  const filename = /\.[cm]?[jt]sx?$/.test(specifier) ? specifier : `${specifier}.ts`;
  return new URL(filename, root).href;
}

function adminExtensionless(specifier, parentURL) {
  if (!parentURL || (!specifier.startsWith("./") && !specifier.startsWith("../"))) return undefined;
  let parentPath;
  try {
    parentPath = fileURLToPath(parentURL);
  } catch {
    return undefined;
  }
  if (!parentPath.includes("/apps/admin/")) return undefined;
  const base = new URL(specifier, parentURL);
  if (/\.[a-z0-9]+$/i.test(base.pathname)) return undefined;
  for (const suffix of [".ts", ".tsx", ".mts", ".js", "/index.ts", "/index.tsx"]) {
    const candidate = new URL(base.href + suffix);
    if (fileExists(candidate)) return candidate.href;
  }
  return undefined;
}

export function resolve(specifier, context, nextResolve) {
  if (specifier === "@sitenera/demo/mock") return nextResolve(specifier, context);
  const themeSpecifier = mapThemeSpecifier(specifier, readThemeDirectoryName(process.env.THEME_DIR));
  if (themeSpecifier) return { url: new URL(themeSpecifier, packagesRoot).href, shortCircuit: true };
  for (const [prefix, root] of packageRoots) {
    if (specifier.startsWith(prefix)) {
      return { url: withSourceExtension(specifier.slice(prefix.length), root), shortCircuit: true };
    }
  }
  if (specifier === "@admin/common/i18n" || specifier === "@admin/common/i18n.ts") {
    return { url: new URL("common/i18n/node.ts", adminRoot).href, shortCircuit: true };
  }
  if (
    (specifier === "@admin/features/cms/public" || specifier === "@admin/features/cms/public.ts")
    && context.parentURL?.includes("/features/survey/field-types.ts")
  ) {
    return { url: new URL("features/cms/public-node.ts", adminRoot).href, shortCircuit: true };
  }
  if (specifier.startsWith("@admin/")) {
    const relative = specifier.slice("@admin/".length);
    return { url: withSourceExtension(relative, adminRoot), shortCircuit: true };
  }
  const adminUrl = adminExtensionless(specifier, context.parentURL);
  if (adminUrl) return { url: adminUrl, shortCircuit: true };
  return nextResolve(specifier, context);
}
