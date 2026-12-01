import { requestService } from "../http/function";

export type ConfigValue =
  | string
  | number
  | boolean
  | null
  | ConfigValue[]
  | { readonly [key: string]: ConfigValue };

export type ConfigRecord = Readonly<{
  key: string;
  value: ConfigValue;
  encoding: "json-row";
  visibility: "private" | "public";
  version: number;
  updatedAt: string;
}>;

export type ConfigListQuery = Readonly<{
  key?: string;
  visibility?: "private" | "public";
  page?: number;
  pageSize?: number;
}>;

export type ConfigList = Readonly<{
  items: readonly ConfigRecord[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}>;

export type ConfigOverview = Readonly<{
  records: number;
  private: number;
  public: number;
}>;

export const configApi = {
  list: (input: ConfigListQuery) => requestService<ConfigList>("GET", "admin/config/list", input),
  overview: () => requestService<ConfigOverview>("GET", "admin/config/overview"),
  read: (key: string) => requestService<ConfigRecord>("GET", "admin/config/read", { key }),
  update: (input: Readonly<{
    key: string;
    value: ConfigValue;
    visibility?: "private" | "public";
  }>) => requestService<ConfigRecord>("PATCH", "admin/config/update", input),
  delete: (key: string) => requestService<{ deleted: true }>("DELETE", "admin/config/delete", { key }),
};
