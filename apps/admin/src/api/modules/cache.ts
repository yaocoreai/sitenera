import { requestService } from "../http/function";

export type CacheEntry = Readonly<{
  key: string;
  value: string;
}>;

export type CacheKey = Readonly<{
  key: string;
}>;

export type CacheListQuery = Readonly<{
  key?: string;
  page?: number;
  pageSize?: number;
}>;

export type CacheList = Readonly<{
  items: readonly CacheKey[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}>;

export const cacheApi = {
  list: (input: CacheListQuery) => requestService<CacheList>("GET", "admin/cache/list", input),
  read: (key: string) => requestService<CacheEntry>("GET", "admin/cache/read", { key }),
  delete: (key: string) =>
    requestService<{ key: string; deleted: true }>("DELETE", "admin/cache/delete", { key }),
  deleteBatch: (keys: readonly string[]) =>
    requestService<{ deleted: number }>("DELETE", "admin/cache/delete-batch", { keys }),
  clear: () => requestService<{ removed: number }>("DELETE", "admin/cache/clear", {}),
};
