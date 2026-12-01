import type { SeoPageContents, SeoPageList } from "./pagination.ts";
import { pageSlot, sectionRenderPayload, slotInstances, type SectionInstance } from "./slots.ts";
import { listFilterActive, standardSectionList } from "./standard-list.ts";
import { sectionListData, useSection } from "./use.ts";
import { sectionPaginationInput } from "./pagination-url.ts";
import type { PagePayload } from "./payload.ts";

export type SectionList = (section: ReturnType<typeof useSection>, locals: unknown, page: number, url: URL) => Promise<SeoPageList>;

export async function preparePageLists(payload: PagePayload, locals: unknown, url: URL): Promise<PagePayload> {
  const input = sectionPaginationInput(url, payload);
  const requested = Number(input.searchParams.get("page") ?? 1);
  const page = Number.isInteger(requested) && requested >= 1 && requested <= 10000 ? requested : 1;
  return { ...payload, sectionLists: sectionListData(await pageContents(payload, locals, page, input)) };
}
const files = import.meta.glob<{ pageList?: SectionList }>("@theme/sections/*/pagination.ts");
const lists = new Map(Object.entries(files).map(([path, load]) => [path.split("/").at(-2), load]));

function standardListMode(value: unknown) {
  return value === "children" || value === "module";
}

function mayProvideList(instance: SectionInstance) {
  return lists.has(instance.key) || standardListMode(instance.setting.list) || typeof instance.settingBinds?.list === "string";
}

export const pageContents: SeoPageContents = async (payload, locals, page, url) => {
  const hasList = [payload.page, payload.template].some(document => Object.keys(document.slots ?? {}).some(name =>
    slotInstances(document, name, []).some(mayProvideList)));
  if (!hasList) return [];
  const { themeTemplateSetting } = await import("./template-settings.ts");
  const template = themeTemplateSetting(payload.page.templateKey);
  const pending = (template?.slots ?? []).flatMap(slot => {
    const sections = slot.scope === "page" ? pageSlot(payload.template, payload.page, slot.key, []) : slotInstances(payload.template, slot.key, []);
    return sections.filter(mayProvideList).map(async (instance): Promise<SeoPageList | undefined> => {
      const source = locals && typeof locals === "object" ? sectionRenderPayload(locals, instance.id) ?? payload : payload;
      const section = useSection({ payload: source, section: instance });
      const provider = (await lists.get(instance.key)?.())?.pageList;
      if (provider) {
        const list = await provider(section, locals, page, url);
        return { ...list, section: instance, filtered: list.filtered || listFilterActive(section.setting, url) };
      }
      if (!standardListMode(section.setting.list)) return;
      return { ...await standardSectionList(source, section.setting, locals, page, url), section: instance };
    });
  });
  return (await Promise.all(pending)).filter(list => list !== undefined);
};
