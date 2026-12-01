import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { TranslationJobEnqueuer } from "./contracts.ts";

type TranslationFollowUp = (queue: TranslationJobEnqueuer, key: string, locale: string, revision: number, claimId: string) => Promise<boolean | void>;
type TranslationRemoval = (queue: TranslationJobEnqueuer, key: string, locale: string, revision: number, claimId: string) => Promise<boolean | void>;
type TranslationRecordChange = Readonly<{ key: string; locale: string; revision: number }>;
type TranslationRecordsChanged = (database: Database, cache: Cache, records: readonly TranslationRecordChange[], queue?: TranslationJobEnqueuer) => Promise<void>;

const followUps: TranslationFollowUp[] = [];
const removals: TranslationRemoval[] = [];
const recordChanges: TranslationRecordsChanged[] = [];

export function registerTranslationFollowUp(followUp: TranslationFollowUp): () => void {
  followUps.push(followUp);
  return () => { const i = followUps.indexOf(followUp); if (i >= 0) followUps.splice(i, 1); };
}

export function registerTranslationRemoval(removal: TranslationRemoval): () => void {
  removals.push(removal);
  return () => { const i = removals.indexOf(removal); if (i >= 0) removals.splice(i, 1); };
}

export async function runTranslationFollowUps(queue: TranslationJobEnqueuer, key: string, locale: string, revision: number, claimId: string) {
  let enqueued = false;
  for (const followUp of followUps) {
    if (await followUp(queue, key, locale, revision, claimId)) enqueued = true;
  }
  return enqueued;
}

export async function runTranslationRemovals(queue: TranslationJobEnqueuer, key: string, locale: string, revision: number, claimId: string) {
  let enqueued = false;
  for (const removal of removals) {
    if (await removal(queue, key, locale, revision, claimId)) enqueued = true;
  }
  return enqueued;
}

export function registerTranslationRecordsChanged(listener: TranslationRecordsChanged): () => void {
  recordChanges.push(listener);
  return () => { const i = recordChanges.indexOf(listener); if (i >= 0) recordChanges.splice(i, 1); };
}

export async function notifyTranslationRecordsChanged(database: Database, cache: Cache, records: readonly TranslationRecordChange[], queue?: TranslationJobEnqueuer) {
  if (!records.length) return;
  const failures = (await Promise.allSettled(recordChanges.map(listener => listener(database, cache, records, queue))))
    .flatMap(result => result.status === "rejected" ? [result.reason] : []);
  if (failures.length) throw new AggregateError(failures, "Translation record notification failed");
}
