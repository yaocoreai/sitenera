import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const sectionKeyPattern = /^[a-z0-9-]+$/;
const cssImportPattern = /import\s+["'](\.[^"']+\.css)["']/g;
const astroImportPattern = /from\s+["'](\.[^"']+\.astro)["']/g;
const styleBlockPattern = /<style(?![^>]*\bis:inline\b)[^>]*>([\s\S]*?)<\/style>/g;
declare const __SITENERA_THEME_SECTIONS_DIR__: string | undefined;

const sectionsDirectory = typeof __SITENERA_THEME_SECTIONS_DIR__ === "string"
  ? __SITENERA_THEME_SECTIONS_DIR__
  : fileURLToPath(new URL("../../theme/sections/", import.meta.url));

type SectionView = (props: { payload: unknown; section: unknown }) => unknown;

export function hasSectionView(key: string) {
  return sectionKeyPattern.test(key) && existsSync(join(sectionsDirectory, key, "render.astro"));
}

export async function loadSectionViews(keys: readonly string[]) {
  const loaded = new Map<string, SectionView>();
  for (const key of new Set(keys)) {
    if (loaded.has(key) || !hasSectionView(key)) continue;
    const file = join(sectionsDirectory, key, "render.astro");
    const href = pathToFileURL(file);
    href.searchParams.set("t", String(statSync(file).mtimeMs));
    const view = (await import(/* @vite-ignore */ href.href) as { default?: unknown }).default;
    if (typeof view === "function") loaded.set(key, view as SectionView);
  }
  return loaded;
}

export function sectionStyles(keys: readonly string[], seen = new Set<string>()) {
  const css: string[] = [];
  for (const key of new Set(keys)) {
    if (!sectionKeyPattern.test(key)) continue;
    collectStyles(join(sectionsDirectory, key, "render.astro"), css, seen, 0);
  }
  return css;
}

function readCss(file: string, css: string[], seen: Set<string>) {
  if (seen.has(file)) return;
  seen.add(file);
  css.push(readFileSync(file, "utf8"));
}

function collectStyles(file: string, css: string[], seen: Set<string>, depth: number) {
  if (depth > 4 || seen.has(file)) return;
  seen.add(file);
  let source: string;
  try {
    source = readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const match of source.matchAll(cssImportPattern)) {
    readCss(join(dirname(file), match[1]), css, seen);
  }
  if (basename(file) === "render.astro" && dirname(file).startsWith(sectionsDirectory)) {
    const folder = basename(dirname(file));
    const cssFile = join(dirname(file), `${folder}.css`);
    if (existsSync(cssFile)) readCss(cssFile, css, seen);
  }
  for (const match of source.matchAll(styleBlockPattern)) {
    const block = match[1].trim();
    if (block) css.push(block);
  }
  if (!file.endsWith(".astro")) return;
  for (const match of source.matchAll(astroImportPattern)) {
    collectStyles(join(dirname(file), match[1]), css, seen, depth + 1);
  }
}
