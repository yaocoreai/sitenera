import { defineValidator } from "../route/validator.ts";

const catalogKey = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

export const enumValidator = defineValidator((s) => {
  const key = s.string().trim().max(64).pattern(catalogKey);
  const visibility = s.enum(["private", "public"] as const);
  const page = s.single(s.coerce.integer().min(1)).default(1);
  const pageSize = s.single(s.coerce.integer().min(1).max(100)).default(20);
  const query = s.object({
    key: s.single(key),
    parentKey: s.single(s.string().trim().max(64).pattern(catalogKey)).optional(),
    parentCode: s.single(
      s.string().trim().min(1).max(128).check(function lowercase(value) {
        return value === value.toLowerCase();
      }),
    ).optional(),
    rootsOnly: s.single(s.coerce.boolean()).optional(),
  }).check(function parent_pair(value) {
    return (value.parentKey === undefined) === (value.parentCode === undefined);
  });
  return {
    query,
    list: s.object({
      page,
      pageSize,
      key: s.single(s.string().trim().max(64)).optional(),
      visibility: s.single(visibility).optional(),
    }),
    read: s.object({
      key: s.single(key),
    }),
    update: s.object({
      key,
      visibility: visibility.optional(),
      expectedRevision: s.integer().min(1).optional(),
    }),
  };
});
