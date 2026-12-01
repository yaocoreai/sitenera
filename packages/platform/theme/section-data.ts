import type { PagePayload } from "./payload.ts";
import { pageSlot, sectionRenderPayload, slotInstances, type SectionInstance } from "./slots.ts";
import { isSectionPreview } from "./surface.ts";
import { sectionListKey, useSection } from "./use.ts";

export type SectionData<Result = unknown> = (section: ReturnType<typeof useSection>, locals: unknown, url: URL) => Result | Promise<Result>;

const files = import.meta.glob<{ loadSectionData: SectionData }>("@theme/sections/*/data.ts");
const providers = new Map(Object.entries(files).map(([path, load]) => [path.split("/").at(-2), load]));

export async function prepareSectionData(payload: PagePayload, locals: object, url: URL, instance?: SectionInstance): Promise<PagePayload> {
  const instances = instance ? [instance] : await pageSections(payload);
  const sections = new Map(instances.flatMap(section => {
    const load = providers.get(section.key);
    return load ? [[sectionListKey(section), { section, load }] as const] : [];
  }));
  const pairs = await Promise.all([...sections].map(async ([key, { section, load }]) => {
    const source = sectionRenderPayload(locals, section.id) ?? payload;
    const provider = await load();
    return [key, await provider.loadSectionData(useSection({ payload: source, section }), locals, url)] as const;
  }));
  return pairs.length ? { ...payload, sectionData: Object.fromEntries(pairs) } : payload;
}

export async function preparePageRenderInput(payload: PagePayload, locals: object, url: URL) {
  const { incompleteEntryList, listTranslationMissing } = await import("./call.ts");
  const lists = !payload.sectionLists && !isSectionPreview(url, payload)
    ? await (await import("./section-lists.ts")).preparePageLists(payload, locals, url)
    : payload;
  const input = await prepareSectionData(lists, locals, url);
  return { input, cacheable: ![payload, lists].some(page => incompleteEntryList(page) || listTranslationMissing(page)) };
}

async function pageSections(payload: PagePayload) {
  const { themeTemplateSetting } = await import("./template-settings.ts");
  const template = themeTemplateSetting(payload.page.templateKey);
  const sections = (template?.slots ?? []).flatMap(slot => slot.scope === "page"
    ? pageSlot(payload.template, payload.page, slot.key, [])
    : slotInstances(payload.template, slot.key, []));
  const layoutHasProvider = Object.keys(payload.theme.slots ?? {}).some(slot =>
    slotInstances(payload.theme, slot, []).some(section => providers.has(section.key)));
  if (!layoutHasProvider) return sections;
  const { useLayoutSlots } = await import("./layout-slots.ts");
  if (!useLayoutSlots(payload)) return sections;
  const { themeCatalog } = await import("./catalog.ts");
  return sections.concat(themeCatalog.layout.slots.flatMap(slot => slotInstances(payload.theme, slot.key, [])));
}
