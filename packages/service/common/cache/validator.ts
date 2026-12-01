import { defineValidator } from "../route/validator.ts";

export const cacheValidator = defineValidator((s) => {
  const key = s.string().min(1).max(1024);
  const page = s.single(s.coerce.integer().min(1)).default(1);
  const pageSize = s.single(s.coerce.integer().min(1).max(100)).default(20);
  return {
    list: s.object({
      key: s.single(s.string().trim().min(1).max(1024)).optional(),
      page,
      pageSize,
    }),
    read: s.object({
      key: s.single(key),
    }),
    delete: s.object({
      key,
    }),
    deleteBatch: s.object({
      keys: s.array(key).min(1).max(100).unique(),
    }),
    clear: s.object({}),
  };
});
