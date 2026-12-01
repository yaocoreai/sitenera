import { defineValidator } from "../route/validator.ts";
import { translationLocaleStatuses } from "./contracts.ts";

const keyPrefix = /^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)*\.?$/;
const keySuffix = /^\.[a-z0-9][a-z0-9-]*$/;
const sceneKey = /^admin-ui(?:\.[a-z0-9][a-z0-9-]*)+$/;
const sceneTextKey = /^[0-9a-f]{8,64}$/;

export const translationValidator = defineValidator((s) => {
  const key = s.string().trim().min(1).max(628).check(function plain_key(value) {
    return !/[\0\r\n]/.test(value);
  });
  const locale = s.string().trim().min(1).max(32);
  const adminSceneContext = s.string().trim().min(1).max(1000);
  const page = s.single(s.coerce.integer().min(1)).default(1);
  const pageSize = s.single(s.coerce.integer().min(1).max(100)).default(20);
  return {
    list: s.object({
      key: s.single(key).optional(),
      keyPrefix: s.single(s.string().trim().min(1).max(628).pattern(keyPrefix)).optional(),
      keyPrefixes: s.array(s.string().trim().min(1).max(628).pattern(keyPrefix)).min(1).max(32).optional(),
      keySuffix: s.single(s.string().trim().min(2).max(65).pattern(keySuffix)).optional(),
      locale: s.single(locale).optional(),
      page,
      pageSize,
    }),
    read: s.object({
      key: s.single(key),
      locale: s.single(locale),
    }),
    update: s.object({
      key,
      locale,
      value: s.json(),
      expectedRevision: s.integer().min(1).optional(),
      sourceChecksum: s.string().trim().min(64).max(64).nullable().optional(),
      sourceVersion: s.integer().min(1).nullable().optional(),
    }),
    delete: s.object({
      key,
      locale,
      expectedRevision: s.integer().min(1),
    }),
    retry: s.union([s.object({ key, locale: locale.optional() }), s.object({ all: s.literal(true) })]),
    progress: s.object({}),
    sources: s.object({
      groupKey: s.single(s.string().trim().min(3).max(64)).optional(),
      status: s.single(s.enum(translationLocaleStatuses)).optional(),
      page,
      pageSize,
    }),
    readSource: s.object({
      key: s.single(key),
    }),
    generate: s.object({
      sourceLocale: locale,
      targetLocale: locale,
      value: s.json(),
      previous: s.json().optional(),
      context: s.string().trim().min(1).max(1000).optional(),
    }),
    ui: s.object({
      locale,
      texts: s.array(s.string().trim().min(1).max(2000)).max(1000),
      follow: s.boolean().optional(),
    }),
    catalog: s.object({
      locale,
      scenes: s.array(s.object({
        key: s.string().trim().min(1).max(200).pattern(sceneKey),
        checksum: s.string().pattern(/^[a-f0-9]{64}$/),
        context: adminSceneContext,
        stamp: s.string().max(100).optional(),
      })).min(1).max(80),
    }),
    scenes: s.object({
      locale,
      scenes: s.array(s.object({
        key: s.string().trim().min(1).max(200).pattern(sceneKey),
        context: adminSceneContext,
        texts: s.record(s.string().pattern(sceneTextKey), s.string().trim().min(1).max(2000)),
      })).min(1).max(100),
    }),
    clearGroup: s.object({
      groupKey: s.string().trim().min(3).max(64),
      declarationRevision: s.integer().min(1).optional(),
    }),
  };
});
