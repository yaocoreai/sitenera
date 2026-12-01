import { queryCmsEntries } from "./entries.ts";
import type { PagePayload } from "./payload.ts";
import { asRecord, entryHref, entryTitle, entryTitleKey, readString } from "./refs.ts";

export function listFilterActive(setting: Readonly<Record<string, unknown>>, url: URL) {
  return Array.isArray(setting.filterParams) && setting.filterParams.some(key =>
    typeof key === "string" && url.searchParams.getAll(key).some(value => value.trim()));
}

export async function standardSectionList(payload: PagePayload, setting: Readonly<Record<string, unknown>>, locals: unknown, page: number, url: URL) {
  const limit = Number(setting.limit ?? 20);
  const pageSize = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.trunc(limit))) : 20;
  const filtered = listFilterActive(setting, url);
  const list = payload.childList;
  if (!list || filtered || (setting.list !== "children" && setting.list !== "module")) return { pageSize, filtered, items: [] };
  const titleKey = entryTitleKey(list.moduleKey);
  if (!titleKey) return { pageSize, filtered, items: [] };
  const result = await queryCmsEntries(locals, {
    moduleId: list.moduleId, locale: payload.locale.code, list: setting.list === "children" ? payload.entry.id : "module",
    page, pageSize, fieldKeys: [titleKey], requireActive: true,
  }, payload);
  const items = result.items.flatMap(value => {
    const row = asRecord(value);
    const title = entryTitle(list.moduleKey, asRecord(row?.fields));
    const id = readString(row?.id);
    return row && id && title ? [{ id, title, href: entryHref(row, payload) }] : [];
  });
  return { pageSize, filtered, items, total: result.total };
}
