import { lookup } from "mrmime";
import type { PublicDocument, PublicModuleIndex, PublicPageDocument, PublicTemplate } from "../../../theme/payload.ts";
import type { CmsEntryQuery } from "../../../theme/entries.ts";
import { seoContract } from "../../../theme/seo-contract.ts";
import { mockAsset, mockDocument, mockEntry, mockReference, mockRefs, mockSection, mockTemplate } from "./data.ts";
import { withSectionIds } from "./section-ids.ts";
import type { MockPageInput, MockSection } from "./payload.ts";

type Fields = Readonly<Record<string, unknown>>;
type MockSlots = Readonly<Record<string, readonly MockSection[]>>;
type MockModuleDefinition = Pick<PublicModuleIndex, "key"> & Partial<Omit<PublicModuleIndex, "key">>;
type MockLayoutInput = Readonly<{
  slots?: MockSlots;
  settings?: Fields;
  bindings?: Fields;
  messages?: Fields;
  hiddens?: readonly string[];
}>;

type MockEntryResult = Readonly<{
  items: readonly unknown[];
  total: number;
  moduleFields?: Readonly<Record<string, unknown>>;
  refs?: MockPageInput["refs"];
}>;

export type MockEntryQuery = CmsEntryQuery & Readonly<{ listIds?: readonly string[] }>;

export type MockSiteDefinition = Readonly<{
  locale: string;
  locales?: readonly string[];
  site?: MockPageInput["site"];
  layout?: PublicDocument;
  templates?: Readonly<Record<string, PublicTemplate>>;
  modules?: readonly MockModuleDefinition[];
  refs?: MockPageInput["refs"];
  queryEntries?: (query: MockEntryQuery) => MockEntryResult | undefined | Promise<MockEntryResult | undefined>;
}>;

export type MockPageDefinition = Readonly<
  Pick<MockPageInput, "entry" | "childList" | "refs" | "seo" | "parentEntry" | "parentModule"> & {
    path: string;
    templateKey: string;
    moduleKey: string;
    locale?: string;
    slots: MockSlots;
    hiddens?: PublicPageDocument["hiddens"];
    export?: boolean;
    assets?: readonly `/assets/${string}`[];
  }
>;

export type MockSectionCase = Readonly<{
  key: string;
  name: string;
  label: string;
  page?: string;
  setting?: MockSection["setting"];
  settingBinds?: MockSection["settingBinds"];
  messages?: MockSection["messages"];
  refs?: MockPageInput["refs"];
}>;

export function defineMockSite({ title, favicon, ...definition }: MockSiteDefinition & {
  title?: string;
  favicon?: ReturnType<typeof defineMockImage>["ref"];
}): MockSiteDefinition {
  if (title === undefined && favicon === undefined) return definition;
  return {
    ...definition,
    site: {
      ...definition.site,
      fields: {
        ...(title !== undefined ? { [seoContract.site.title]: title } : {}),
        ...(favicon !== undefined ? { [seoContract.site.favicon]: favicon } : {}),
        ...definition.site?.fields,
      },
    },
  };
}

export function defineMockPage(definition: Omit<MockPageDefinition, "slots"> & { slots?: MockSlots }): MockPageDefinition {
  return { ...definition, slots: withSectionIds(definition.slots, "page") };
}

export function defineMockSectionCase({ settings, bindings, ...definition }: MockSectionCase & {
  settings?: Fields;
  bindings?: Fields;
}): MockSectionCase {
  return {
    ...definition,
    ...(settings !== undefined ? { setting: settings } : {}),
    ...(bindings !== undefined ? { settingBinds: bindings } : {}),
  };
}

export function defineMockEntry({ id, title, description, image, module, path, fields }: Readonly<{
  id: string;
  title?: string;
  description?: string;
  image?: ReturnType<typeof defineMockImage>["ref"];
  module?: string;
  path?: string;
  fields?: Fields;
}>) {
  const keys = seoContract.entry;
  return {
    ...mockEntry({
      ...(title !== undefined ? { [keys.title]: title } : {}),
      ...(description !== undefined ? { [keys.description]: description } : {}),
      ...(image !== undefined ? { [keys.image]: image } : {}),
      ...fields,
    }, { id }),
    ...(module !== undefined ? { moduleKey: module } : {}),
    ...(path !== undefined ? { page: { fullPath: path } } : {}),
  };
}

export function defineMockImage({ id, src, ...options }: {
  id: string;
  src: string;
  alt?: string;
  contentType?: string;
  width?: number;
  height?: number;
}) {
  return {
    asset: mockAsset(id, src, { ...options, contentType: options.contentType ?? lookup(src.split(/[?#]/, 1)[0] ?? "") }),
    ref: mockReference("asset.image", id),
  };
}

export function defineMockRefs({ images, entries }: {
  images?: readonly ReturnType<typeof defineMockImage>[];
  entries?: Readonly<Record<string, readonly unknown[]>>;
} = {}) {
  return mockRefs({ image: images?.map(image => image.asset), module: entries });
}

export function defineMockSection({ key, id, settings, bindings, messages }: {
  key: string;
  id?: string;
  settings?: Fields;
  bindings?: Fields;
  messages?: Fields;
}): MockSection {
  return { ...mockSection(key, settings, { settingBinds: bindings, messages }), ...(id === undefined ? {} : { id }) };
}

export function defineMockLayout({ slots, settings, bindings, messages, hiddens }: MockLayoutInput = {}) {
  return mockDocument({ slots: withSectionIds(slots, "layout"), setting: settings, settingBinds: bindings, messages, hiddens });
}

export function defineMockTemplate({ key, instance, slots, settings, bindings, messages, hiddens }: MockLayoutInput & {
  key: string;
  instance?: string;
}) {
  return mockTemplate(key, { instanceKey: instance, slots: withSectionIds(slots, "template"), setting: settings, settingBinds: bindings, messages, hiddens });
}

export function defineMockModule(definition: MockModuleDefinition) {
  return definition;
}

export function defineMockEntryQuery({ module, category, items, refs }: {
  module: string;
  category?: { list: string; entry: string };
  items: readonly unknown[];
  refs?: MockEntryResult["refs"];
}) {
  return (query: MockEntryQuery): MockEntryResult | undefined => {
    if (query.moduleId !== module || query.list || query.keyword || query.filters?.length
      || query.parentBranchIds?.length || query.categoryBranch || query.listIds !== undefined) return undefined;
    if (query.categoryList?.listKey !== category?.list || query.categoryList?.categoryEntryId !== category?.entry) return undefined;
    const page = query.page ?? 1;
    const size = query.pageSize ?? 20;
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(size) || size < 1) return undefined;
    const start = (page - 1) * size;
    return { items: items.slice(start, start + size), total: query.includeTotal === false ? 0 : items.length, ...(refs ? { refs } : {}) };
  };
}
