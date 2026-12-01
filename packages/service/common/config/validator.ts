import { defineValidator } from "../route/validator.ts";

const configKeyPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export const configValidator = defineValidator((s) => {
  const key = s.string().trim().max(240).pattern(configKeyPattern);
  const visibility = s.enum(["private", "public"] as const);
  const page = s.single(s.coerce.integer().min(1)).default(1);
  const pageSize = s.single(s.coerce.integer().min(1).max(100)).default(20);
  return {
    query: s.object({
      key: s.single(key),
    }),
    list: s.object({
      key: s.single(key).optional(),
      visibility: s.single(visibility).optional(),
      page,
      pageSize,
    }),
    read: s.object({
      key: s.single(key),
    }),
    update: s.object({
      key,
      value: s.json(),
      visibility: visibility.optional(),
    }),
    delete: s.object({
      key,
    }),
  };
});
