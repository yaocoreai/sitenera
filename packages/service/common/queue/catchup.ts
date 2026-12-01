import { log, detailText } from "@platform/log/index.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { BackgroundTransportEnvelope, QueueRuntime } from "@platform/queue/transport.ts";
import { unconfirmedQueueBatchMessages } from "@platform/queue/transport.ts";
import {
  backgroundErrorMessage,
  isWorkersPlatformLimitError,
  sendQueueBatch,
} from "./persistence.ts";

const MAX_D1_IN_IDS = 80;

export function catchupClaimPredicate(database: Database, count: number, eligibility: string) {
  const ids = Array.from({ length: count }, () => "?").join(",");
  const byId = database.dialect === "postgres"
    ? `id=any((select array[${ids}])::text[])`
    : `id in (${ids})`;
  return `${byId} and case when ${eligibility} then 1 else 0 end=1`;
}

export type PersistentCatchupRow = Readonly<{
  id: string;
  queue_key: string;
  status: string;
  trace_id?: string | null;
}>;

export async function dispatchPersistentCatchup(
  input: Readonly<{
    module: "queue" | "event";
    database: Database;
    transport: QueueRuntime;
    now: string;
    limit: number;
    signal?: AbortSignal;
    drain?: {
      drainUntilMs?: number;
      failedQueueKeys: Set<string>;
      stop: { current: boolean };
    };
    selectRows(
      excludedQueueKeys: readonly string[],
      limit: number,
    ): Promise<readonly PersistentCatchupRow[]>;
    claimStatement(claimId: string, ids: readonly string[]): DatabaseStatement;
    confirmedIds(claimId: string, ids: readonly string[]): Promise<readonly string[]>;
    deferStatement(claimId: string, status: string, ids: readonly string[]): DatabaseStatement;
    dispatchedStatement(claimId: string, ids: readonly string[]): DatabaseStatement;
    failedStatement(
      claimId: string,
      ids: readonly string[],
      message: string,
    ): DatabaseStatement;
    envelope(row: PersistentCatchupRow): BackgroundTransportEnvelope;
  }>,
) {
  if (input.signal?.aborted || drainStopped(input.drain)) {
    return { dispatched: 0, failed: 0, saturated: false };
  }
  const limit = Math.min(input.limit, input.transport.availableCatchupSlots?.() ?? input.limit);
  if (limit <= 0) {
    return { dispatched: 0, failed: 0, saturated: false };
  }
  const excluded = input.drain ? [...input.drain.failedQueueKeys] : [];
  const selected = await input.selectRows(excluded, limit);
  const remaining = input.transport.availableCatchupSlots?.() ?? limit;
  const rows = selected.length > remaining ? selected.slice(0, remaining) : selected;
  let saturated = selected.length >= limit || rows.length < selected.length;
  if (!rows.length || input.signal?.aborted || drainStopped(input.drain)) {
    return { dispatched: 0, failed: 0, saturated: false };
  }
  const claimId = crypto.randomUUID();
  const idChunks = chunkArray(
    rows.map((row) => row.id),
    MAX_D1_IN_IDS,
  );
  let claimResults;
  try {
    claimResults = await input.database.batch(
      idChunks.map((ids) => input.claimStatement(claimId, ids)),
    );
  } catch (error) {
    if (!isWorkersPlatformLimitError(error)) throw error;
    return stopUnsent(input, idChunks, claimId, "claim", error);
  }
  const totalClaimed = claimResults.reduce(
    (sum, item) => sum + Number(item.rowsWritten ?? 0),
    0,
  );
  if (totalClaimed <= 0) return { dispatched: 0, failed: 0, saturated };
  let claimedRows = rows;
  if (totalClaimed < rows.length) {
    try {
      const claimedIdSet = new Set<string>();
      for (const ids of idChunks) {
        for (const id of await input.confirmedIds(claimId, ids)) claimedIdSet.add(id);
      }
      claimedRows = rows.filter((row) => claimedIdSet.has(row.id));
    } catch (error) {
      if (!isWorkersPlatformLimitError(error)) throw error;
      return stopUnsent(input, idChunks, claimId, "claim-readback", error);
    }
  }
  const sendCapacity = input.signal?.aborted || drainStopped(input.drain)
    ? 0
    : input.transport.availableCatchupSlots?.() ?? claimedRows.length;
  const deferred = claimedRows.slice(sendCapacity);
  if (deferred.length) {
    claimedRows = claimedRows.slice(0, sendCapacity);
    saturated = true;
  }
  const claims = claimedRows.map((row) => ({
    id: row.id,
    queueKey: row.queue_key,
    status: row.status,
    message: input.envelope(row),
  }));
  if (!claims.length && !deferred.length) return { dispatched: 0, failed: 0, saturated };
  const groups = new Map<string, typeof claims>();
  for (const claim of claims) {
    const group = groups.get(claim.queueKey) ?? [];
    group.push(claim);
    groups.set(claim.queueKey, group);
  }
  let dispatched = 0;
  let failed = 0;
  const results = await Promise.all(
    [...groups.entries()].map(async ([queueKey, group]) => {
      const messages = group.map((claim) => ({ body: claim.message, queueKey }));
      try {
        await sendQueueBatch(input.transport, messages);
        return [{ ok: true as const, group }];
      } catch (error) {
        const pending = new Set(unconfirmedQueueBatchMessages(error, messages).map(({ body }) => body));
        const accepted = group.filter((claim) => !pending.has(claim.message));
        return [
          ...(accepted.length ? [{ ok: true as const, group: accepted }] : []),
          {
            ok: false as const,
            group: group.filter((claim) => pending.has(claim.message)),
            queueKey,
            message: backgroundErrorMessage(error),
            platformLimit: isWorkersPlatformLimitError(error),
          },
        ];
      }
    }),
  );
  const outcomes = results.flat();
  const acceptedStatements: DatabaseStatement[] = [];
  const remainingStatements: DatabaseStatement[] = [];
  let platformLimited = false;
  for (const outcome of outcomes) {
    const byStatus: Record<string, number> = {};
    for (const claim of outcome.group) byStatus[claim.status] = (byStatus[claim.status] ?? 0) + 1;
    log.info({ module: input.module, feature: "catchup-send", message: detailText({
      queue: outcome.ok ? outcome.group[0].queueKey : outcome.queueKey,
      result: outcome.ok ? "accepted" : "unconfirmed", ...byStatus,
      ...(outcome.ok ? {} : { reason: outcome.message }),
    }) });
    const chunks = chunkArray(outcome.group.map((claim) => claim.id), MAX_D1_IN_IDS);
    if (outcome.ok) {
      dispatched += outcome.group.length;
      acceptedStatements.push(...chunks.map(ids => input.dispatchedStatement(claimId, ids)));
      continue;
    }
    failed += outcome.group.length;
    remainingStatements.push(...chunks.map(ids => input.failedStatement(claimId, ids, outcome.message)));
    input.drain?.failedQueueKeys.add(outcome.queueKey);
    if (outcome.platformLimit) {
      platformLimited = true;
      if (input.drain) input.drain.stop.current = true;
      log.warn({
        module: input.module,
        feature: "catchup-limited",
        message: detailText({ phase: "send", claimId, queue: outcome.queueKey, reason: outcome.message }),
      });
    }
  }
  for (const status of new Set(deferred.map((row) => row.status))) {
    const ids = deferred.filter((row) => row.status === status).map((row) => row.id);
    remainingStatements.push(...chunkArray(ids, MAX_D1_IN_IDS).map((part) =>
      input.deferStatement(claimId, status, part),
    ));
  }
  try {
    await input.database.batch([...acceptedStatements, ...remainingStatements]);
  } catch (error) {
    if (input.drain) input.drain.stop.current = true;
    log.error({
      module: input.module,
      feature: "catchup-settlement",
      message: detailText({ claimId, accepted: dispatched, unconfirmed: failed, deferred: deferred.length }),
      error,
    });
    if (remainingStatements.length) {
      try {
        await input.database.batch(remainingStatements);
      } catch (retryError) {
        log.error({ module: input.module, feature: "catchup-settlement-recovery", message: detailText({ claimId }), error: retryError });
      }
    }
    return { dispatched, failed, saturated: false, interrupted: true as const };
  }
  return { dispatched, failed, saturated, ...(platformLimited ? { interrupted: true as const } : {}) };
}

function drainStopped(drain: { drainUntilMs?: number; stop: { current: boolean } } | undefined) {
  if (!drain) return false;
  if (drain.stop.current) return true;
  return drain.drainUntilMs !== undefined && Date.now() >= drain.drainUntilMs;
}

async function stopUnsent(
  input: Readonly<{
    module: "queue" | "event";
    database: Database;
    drain?: { stop: { current: boolean } };
    failedStatement(
      claimId: string,
      ids: readonly string[],
      message: string,
    ): DatabaseStatement;
  }>,
  idChunks: readonly (readonly string[])[],
  claimId: string,
  phase: "claim" | "claim-readback",
  error: unknown,
) {
  if (input.drain) input.drain.stop.current = true;
  const detail = detailText({ phase, claimId });
  log.warn({ module: input.module, feature: "catchup-limited", message: detail, error });
  try {
    const reason = backgroundErrorMessage(error);
    await input.database.batch(idChunks.map((ids) => input.failedStatement(claimId, ids, reason)));
  } catch (recoveryError) {
    log.error({ module: input.module, feature: "catchup-settlement-recovery", message: detail, error: recoveryError });
  }
  return { dispatched: 0, failed: 0, saturated: false, interrupted: true as const };
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}
