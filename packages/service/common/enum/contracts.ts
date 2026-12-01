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

export type EnumCatalog = EnumCatalogRecord & Readonly<{
  items: readonly EnumItem[];
}>;

export type EnumCatalogWrite = Readonly<{
  key: string;
  visibility?: EnumVisibility;
  expectedRevision?: number;
  actor?: string;
}>;

export type EnumParent = Readonly<{ key: string; code: string }>;

export interface Enums {
  listCatalogs(
    page: number,
    pageSize: number,
    filters?: Readonly<{
      key?: string;
      visibility?: EnumVisibility;
    }>,
  ): Promise<Readonly<{
    items: readonly EnumCatalogRecord[];
    total: number;
    page: number;
    pageSize: number;
    pageCount: number;
  }>>;
  getCatalog(key: string): Promise<EnumCatalogRecord | undefined>;
  list(key: string, parent?: EnumParent, rootsOnly?: boolean): Promise<EnumCatalog | undefined>;
  listPublic(key: string, parent?: EnumParent, rootsOnly?: boolean): Promise<EnumCatalog | undefined>;
  setCatalog(input: EnumCatalogWrite): Promise<EnumCatalogRecord>;
  overview(): Promise<Readonly<{
    catalogs: number;
    private: number;
    public: number;
    items: number;
    active: number;
    inactive: number;
  }>>;
}
