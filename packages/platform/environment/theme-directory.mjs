import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const themeDirectoryPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function readThemeDirectoryName(value) {
  if (value === undefined || value === null || value === "") return "theme-lite";
  if (typeof value !== "string") throw new Error("THEME_DIR must be a string");
  const text = value.trim();
  if (!text) return "theme-lite";
  if (!themeDirectoryPattern.test(text)) {
    throw new Error("THEME_DIR must be a single directory name under packages");
  }
  return text;
}

export function resolveThemeDirectory(themeRoot, value) {
  const name = readThemeDirectoryName(value);
  const directory = join(themeRoot, name);
  const stats = existsSync(directory) ? statSync(directory) : undefined;
  if (!stats?.isDirectory()) throw new Error(`THEME_DIR directory is missing: ${directory}`);
  if (!existsSync(join(directory, "manifest.ts"))) {
    throw new Error(`THEME_DIR directory is missing manifest.ts: ${directory}`);
  }
  return { name, directory };
}

export function inactiveThemeScanGlobs(srcRoot, activeName) {
  const active = readThemeDirectoryName(activeName);
  const globs = [];
  for (const entry of readdirSync(srcRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === active || !themeDirectoryPattern.test(entry.name)) continue;
    if (!existsSync(join(srcRoot, entry.name, "manifest.ts"))) continue;
    globs.push(`!${join(srcRoot, entry.name).replaceAll("\\", "/")}/**`);
  }
  return globs;
}

export function mapThemeSpecifier(specifier, directoryName) {
  const prefix = ["@theme"].find((item) => specifier === item || specifier.startsWith(`${item}/`));
  if (!prefix) return undefined;
  const relative = `${directoryName}${specifier.slice(prefix.length)}`;
  return /\.[a-z0-9]+$/i.test(relative) ? relative : `${relative}.ts`;
}
