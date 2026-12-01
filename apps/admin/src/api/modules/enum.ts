import { requestService } from "../http/function";

export type EnumVisibility = "private" | "public";

export type EnumItem = Readonly<{
  key: string;
  code: string;
  label: string;
  hasChildren?: boolean;
  parent?: Readonly<{ key: string; code: string }>;
}>;

export type EnumCatalogRecord = Readonly<{
  key: string;
  visibility: EnumVisibility;
  revision: number;
  updatedAt: string | null;
}>;

export type EnumCatalogListQuery = Readonly<{
  page?: number;
  pageSize?: number;
  key?: string;
  visibility?: EnumVisibility;
}>;

export type EnumCatalogList = Readonly<{
  items: readonly EnumCatalogRecord[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}>;

export type EnumOverview = Readonly<{
  catalogs: number;
  private: number;
  public: number;
  items: number;
  active: number;
  inactive: number;
}>;

export type EnumCatalog = EnumCatalogRecord & Readonly<{
  items: readonly EnumItem[];
}>;

export type EnumItemsQuery = Readonly<{
  key: string;
  rootsOnly?: boolean;
  parentKey?: string;
  parentCode?: string;
}>;

export type EnumCatalogUpdate = Readonly<{
  key: string;
  visibility?: EnumVisibility;
  expectedRevision?: number;
}>;

export const enumApi = {
  list: (input: EnumCatalogListQuery = {}) =>
    requestService<EnumCatalogList>("GET", "admin/enum/list", input),
  overview: () => requestService<EnumOverview>("GET", "admin/enum/overview"),
  read: (key: string) => requestService<EnumCatalogRecord>("GET", "admin/enum/read", { key }),
  items: (input: EnumItemsQuery) => requestService<EnumCatalog>("GET", "admin/enum/items", input),
  update: (input: EnumCatalogUpdate) =>
    requestService<EnumCatalogRecord>("PATCH", "admin/enum/update", input),
  getPublic: (input: EnumItemsQuery) => requestService<EnumCatalog>("GET", "public/enum/get", input),
};
