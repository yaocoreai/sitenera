import { resolveThemeDirectory } from "../environment/theme-directory.mjs";

export function resolveDemoThemeDirectory(packagesDirectory, name) {
  return resolveThemeDirectory(packagesDirectory, name == null || (typeof name === "string" && !name.trim()) ? "theme-lite" : name);
}
