import { s, type Infer } from "@platform/schema/index.ts";
import { defineJob } from "../queue/service.ts";

const translationLocale = s.string().trim().min(1).max(32);
const translationKey = s.string().trim().min(1).max(628);

export const translationTranslateKeyPayload = s.object({
  groupKey: s.string().min(3).max(64),
  key: translationKey,
  version: s.integer().min(1),
  locale: translationLocale,
  attemptId: s.string().min(36).max(36),
});

export const translationSyncGroupPayload = s.object({
  groupKey: s.string().min(3).max(64),
  cursor: translationKey.optional(),
});

export type TranslationTranslateKeyPayload = Infer<typeof translationTranslateKeyPayload>;
export type TranslationSyncGroupPayload = Infer<typeof translationSyncGroupPayload>;

export const translationTranslateKeyJob = defineJob({
  key: "translation.translate-key",
  revision: 4,
  delivery: "direct",
  defaultQueueKey: "default",
  payloadVersion: 2,
  maxAttempts: 1,
  replaySafety: "idempotent",
  payload: translationTranslateKeyPayload,
});

export const translationSyncGroupJob = defineJob({
  key: "translation.sync-group",
  revision: 2,
  delivery: "direct",
  defaultQueueKey: "default",
  payloadVersion: 2,
  maxAttempts: 3,
  replaySafety: "idempotent",
  payload: translationSyncGroupPayload,
});

