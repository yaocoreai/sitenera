import type { ErrorPayload, PagePayload } from "./payload.ts";
import type { SectionInstance } from "./slots.ts";
import { themeSectionSettingKeys } from "./section-setting-keys.ts";
import { requireThemeKeys, themeFolderKey } from "./theme-files.ts";

type SlotPayload = PagePayload | ErrorPayload;

export type SectionView = (props: { payload: SlotPayload; section: SectionInstance }) => unknown;

const modules = import.meta.glob<SectionView>("@theme/sections/*/render.astro", { import: "default" });
const views = new Map(Object.entries(modules).map(([path, load]) => [themeFolderKey(path), load]));
const sectionCss = import.meta.glob<string>("@theme/sections/*/*.css", { eager: true, query: "?raw&section-css", import: "default" });
const sectionCssByKey = new Map<string, string>();
for (const [path, text] of Object.entries(sectionCss)) {
  const folder = path.split("/").at(-2);
  const file = path.split("/").at(-1);
  if (folder && file === `${folder}.css`) sectionCssByKey.set(folder, text);
}

requireThemeKeys(views.keys(), [...themeSectionSettingKeys], "section render");

export function hasSectionView(key: string) {
  return views.has(key);
}

export async function loadSectionViews(keys: readonly string[]) {
  const loaded = await Promise.all([...new Set(keys)].flatMap(key => {
    const load = views.get(key);
    return load ? [load().then(view => [key, view] as const)] : [];
  }));
  return new Map(loaded);
}

export function sectionStyles(keys: readonly string[], seen?: Set<string>) {
  const css: string[] = [];
  const recorded = seen ?? new Set<string>();
  for (const key of new Set(keys)) {
    const marker = `section-css:${key}`;
    if (recorded.has(marker)) continue;
    const text = sectionCssByKey.get(key);
    if (!text) continue;
    recorded.add(marker);
    css.push(text);
  }
  return css;
}
