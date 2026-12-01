import { paginationFormat, paginationInput, paginationUrl } from "../http/pagination-url.ts";
import { paginationRoute } from "./pagination-route.ts";
import { adaptPublicPayload } from "./adapt.ts";
import { incompleteEntryList, publicPageUnavailable, readPublicPage } from "./call.ts";
import type { PagePayload, SeoDocument } from "./payload.ts";
import type { SectionInstance } from "./slots.ts";
import { entryTitle, readString } from "./refs.ts";
import { seoDocumentLinks } from "./seo.ts";

type SeoListItem = Readonly<{ id: string; title: string; href: string }>;
export type SeoPageList = {
  readonly filtered?: boolean;
  readonly total?: number;
  readonly section?: SectionInstance;
  readonly renderData?: unknown;
  readonly pageMatches?: boolean;
} & (Readonly<{ pageSize: number; items: readonly SeoListItem[] }>
  | Readonly<{ pageSize: number; itemIds: readonly string[]; titles: readonly string[] }>);
export type SeoPageContents = (payload: PagePayload, locals: unknown, page: number, url: URL) =>
  Promise<readonly SeoPageList[]>;

function visibleItems(list: SeoPageList): readonly SeoListItem[] {
  if ("items" in list) return list.items;
  return list.itemIds.map((id, i) => ({ id, title: list.titles[i] ?? "", href: "" }));
}

export function hasPageItems(list: SeoPageList) {
  return list.pageMatches !== false && ("items" in list ? list.items : list.itemIds).length > 0;
}

export async function paginatedDocument(payload: PagePayload, url: URL, locals: unknown, contents: readonly SeoPageList[], pageContents: SeoPageContents): Promise<SeoDocument | undefined> {
  const format = paginationFormat(payload.seo);
  const collection = payload.route.canonical && new URL(payload.route.canonical).pathname;
  const input = paginationInput(url, collection);
  const values = input.searchParams.getAll("page");
  if (values.length > 1 || (values.length && !/^[1-9]\d*$/.test(values[0]!))) return;
  const page = Number(values[0] ?? 1);
  if (!Number.isSafeInteger(page) || payload.preview || payload.seoNoindex || !payload.route.baseUrl) return;
  const filtered = contents.some(list => list.filtered);
  if (!filtered && !contents.some(hasPageItems)) return;
  const base = seoDocumentLinks(payload);
  if (filtered) return { urls: { canonical: base.canonical, alternates: [] } };
  const current = new URL(input.pathname, payload.route.baseUrl).href;
  if (base.canonical !== current) return;

  const elements = contents.flatMap(list => visibleItems(list).flatMap(item => {
    const name = item.title.trim();
    const href = item.href.trim();
    if (!name || !href || href.startsWith("#") || !URL.canParse(href, current)) return [];
    const link = new URL(href, current);
    return ["http:", "https:"].includes(link.protocol) && !link.username && !link.password
      ? [{ name, url: link.href }] : [];
  }));
  const itemList = elements.length ? {
    "@context": "https://schema.org", "@type": "ItemList",
    itemListElement: elements.map((item, i) => ({ "@type": "ListItem", position: i + 1, ...item })),
  } : undefined;
  const pagination = {
    number: page,
    itemList,
    heading: readString(payload.seoFields?.title) || entryTitle(payload.module.key, payload.entry.fields) || readString(payload.entry.fields.title),
    firstItemTitle: contents.flatMap(visibleItems).find(item => item.title.trim())?.title.trim() ?? "",
  };
  if (page === 1) return { pagination };

  const canonical = paginationUrl(new URL(current), page, url.pathname === input.pathname ? "query" : "path").href;
  async function equivalent(href: string): Promise<{ address?: string; incomplete?: true }> {
    if (href === current) return { address: canonical };
    const target = new URL(href);
    const result = await readPublicPage(locals, { host: target.hostname, path: target.pathname, origin: target.origin, search: "" });
    if (publicPageUnavailable(result)) return { incomplete: true };
    if (result instanceof Response) return {};
    const other = adaptPublicPayload(result, target);
    if (other.kind !== "page" || other.seoNoindex || other.page.id !== payload.page.id || other.site.id !== payload.site.id) return {};
    const otherLinks = seoDocumentLinks(other);
    if (otherLinks.canonical !== href || !otherLinks.alternates.some((link) => link.href === current)) return {};
    const route = await paginationRoute(target, page, format, locals);
    if (!route.complete) return { incomplete: true };
    const address = paginationUrl(target, page, route.format);
    const alternate = adaptPublicPayload(result, address);
    if (alternate.kind !== "page") return {};
    const translated = await pageContents(alternate, locals, page, paginationInput(address, target.pathname));
    if (incompleteEntryList(alternate)) return { incomplete: true };
    if (translated.some(list => list.filtered) || translated.length !== contents.length) return {};
    const matches = translated.every((list, index) => {
      const source = contents[index]!;
      const items = visibleItems(list), sourceItems = visibleItems(source);
      return list.pageSize === source.pageSize && hasPageItems(list) === hasPageItems(source) && items.length === sourceItems.length &&
        items.every((item, position) => item.id && item.id === sourceItems[position]?.id);
    });
    return matches ? { address: address.href } : {};
  }

  const targets = [...new Set(base.alternates.map((item) => item.href))];
  const results = new Map(await Promise.all(targets.map(async href => [href, await equivalent(href)] as const)));
  const alternates = base.alternates.flatMap(link => {
    const address = results.get(link.href)?.address;
    return address ? [{ hreflang: link.hreflang, href: address }] : [];
  });
  const incomplete = [...results.values()].some(result => result.incomplete);
  return { urls: { canonical, alternates }, pagination, ...(incomplete ? { incomplete: true } : {}) };
}
