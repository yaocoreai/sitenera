import { catchupQueueScope, chronologicalCandidates } from "./candidate-page.ts";
import { queueJobReadyPredicate } from "./model/sql.ts";
import { detailText, log } from "@platform/log/index.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr, Expression } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { storedReplaySafety } from "./error.ts";
import {
  backgroundRecoverableFirst,
  backgroundStaleLease,
  backgroundStaleDispatch,
  observedBackgroundAttempt,
  unreadableInstant,
} from "./instant.ts";
import type { JobDefinition } from "./job/definition.ts";
import { catchupClaimPredicate, dispatchPersistentCatchup } from "./catchup.ts";
import type { BackgroundPersistenceDependencies } from "./dependencies.ts";
import { tryResolveBackgroundDefinition } from "./resolve.ts";
import { BACKGROUND_DISPATCH_STALE_MS, BACKGROUND_FAIR_LANE } from "@platform/queue/timing.ts";

const waitingPredicate = `(status='running' or status in ('dispatching','dispatched') or ${queueJobReadyPredicate})`;
const recoverableFirst = backgroundRecoverableFirst;
const staleLease = backgroundStaleLease;
const staleJobPredicate =
  `((${backgroundStaleDispatch} and (not_after is null or not_after>?)) or (status='running' and ${staleLease}))`;

export function readyQueueJobsQuery(database: Database, now: string, queueKeys?: readonly string[]) {
  const ready = orm(database).table("queue_job_records")
    .where(new Expression(() => queueJobReadyPredicate))
    .where(expr.lte(expr.col("available_at"), now))
    .where(expr.any(expr.isNull(expr.col("not_after")), expr.gt(expr.col("not_after"), now)));
  return queueKeys === undefined ? ready : ready.where(new Expression(() => catchupQueueScope(queueKeys)));
}

export function prepareNormalizeQueueAvailableAt(
  database: Database,
  now: string,
  limit: number,
) {
  const db = orm(database);
  return db
    .table("queue_job_records")
    .updateRaw("available_at=?")
    .whereRaw(
      `id in (select id from (select id from queue_job_records where ${waitingPredicate} and ${unreadableInstant("available_at")} order by case when status='running' then 0 when status in ('dispatching','dispatched') then 1 else 2 end, id limit ?) as selected)`,
    )
    .statement(now, limit);
}

export async function recoverStaleQueueJobs(
  database: Database,
  now: string,
  limit: number,
  resolveJob: (key: string) => Promise<JobDefinition | undefined>,
) {
  const before = new Date(Date.parse(now) - BACKGROUND_DISPATCH_STALE_MS).toISOString();
  const db = orm(database);
  const jobs = (
    await db
      .table("queue_job_records")
      .selectRaw(
        "id,job_key,status,current_attempt_id,not_after,retry_limit,attempt_count,replay_safety",
      )
      .whereRaw(staleJobPredicate)
      .orderByRaw(`${recoverableFirst},updated_at,id`)
      .limitRaw("?")
      .statement(before, before, now, now, limit)
      .all<{
        id: string;
        job_key: string;
        status: string;
        current_attempt_id?: string;
        not_after: string | null;
        retry_limit: number;
        attempt_count: number;
        replay_safety: string;
      }>()
  ).results;
  let recovered = 0;
  const jobGroups: { transition: string; statements: ReturnType<Database["prepare"]>[] }[] = [];
  for (const row of jobs) {
    const resolved = await tryResolveBackgroundDefinition("job", row.job_key, () =>
      resolveJob(row.job_key),
    );
    if (!resolved.ok) continue;
    const definition = resolved.value;
    const started = row.status === "running";
    const replaySafety = storedReplaySafety(row.replay_safety);
    const expired =
      started &&
      Boolean(definition) &&
      replaySafety !== "manual" &&
      row.not_after !== null &&
      row.not_after <= now;
    const unknown = started && !expired && (!definition || replaySafety === "manual");
    const exhausted =
      started && !expired && !unknown && Number(row.attempt_count) >= Number(row.retry_limit);
    const status = expired
      ? "expired"
      : unknown
        ? "unknown_outcome"
        : exhausted
          ? "dead_letter"
          : "consume_failed";
    const db = orm(database);
    const observed = observedBackgroundAttempt(row.current_attempt_id);
    const statements = [
      db
        .table("queue_job_records")
        .updateRaw(
          "available_at=case when status='running' then ? else available_at end,status=?,current_attempt_id=null,lease_until=null,error_message=?,completed_at=case when ?='expired' then ? else completed_at end,updated_at=?",
        )
        .whereRaw(
          `id=? and status=? and ${observed.predicate} and ${staleJobPredicate}`,
        )
        .statement(
          now,
          status,
          expired
            ? "Stale execution expired"
            : exhausted
              ? "Stale execution reached its retry limit"
              : "Stale execution recovered",
          status,
          now,
          now,
          row.id,
          row.status,
          ...observed.bindings,
          before,
          before,
          now,
          now,
        ),
    ];
    if (row.current_attempt_id) {
      const db = orm(database);
      statements.push(
        db
          .table("queue_job_attempts")
          .where(
            expr.all(
              expr.eq(expr.col("id"), row.current_attempt_id),
              expr.eq(expr.col("status"), "running"),
              db
                .table("queue_job_records")
                .project(expr.number(1))
                .where(
                  expr.all(
                    expr.eq(expr.col("id"), row.id),
                    expr.eq(expr.col("status"), status),
                    expr.isNull(expr.col("current_attempt_id")),
                    expr.eq(expr.col("updated_at"), now),
                  ),
                )
                .exists(),
            ),
          )
          .update({
            status: unknown ? "unknown_outcome" : "interrupted",
            finished_at: now,
            error_message: "Stale execution recovered",
            updated_at: now,
          })
          .statement(),
      );
    }
    jobGroups.push({ transition: `${row.status}_to_${status}`, statements });
  }
  if (jobGroups.length) {
    const recoveredJobs = await database.batch(jobGroups.flatMap(group => group.statements));
    let offset = 0;
    const transitions: Record<string, number> = {};
    for (const group of jobGroups) {
      const changed = Number(recoveredJobs[offset]?.rowsWritten ?? 0);
      if (changed) transitions[group.transition] = (transitions[group.transition] ?? 0) + changed;
      recovered += changed;
      offset += group.statements.length;
    }
    if (recovered) log.info({ module: "queue", feature: "stale-recovery", message: detailText(transitions) });
  }
  return { recovered, selected: jobs.length };
}

export async function dispatchReadyQueueJobs(
  dependencies: BackgroundPersistenceDependencies,
  fixedNow: string | undefined,
  limit: number,
  signal?: AbortSignal,
  drain?: {
    drainUntilMs?: number;
    failedQueueKeys: Set<string>;
    stop: { current: boolean };
  },
) {
  const database = await dependencies.getDatabase();
  const now = fixedNow ?? new Date().toISOString();
  return dispatchPersistentCatchup({
    module: "queue",
    database,
    transport: dependencies.getQueueTransport(),
    now,
    limit,
    signal,
    drain,
    selectRows: (excluded, batchLimit) => selectFairQueueJobs(database, now, batchLimit, excluded, dependencies.dispatchQueueKeys),
    claimStatement: (claimId, ids) =>
      orm(database)
        .table("queue_job_records")
        .updateRaw("status='dispatching',dispatch_claim_id=?,updated_at=?")
        .whereRaw(
          catchupClaimPredicate(database, ids.length, `${queueJobReadyPredicate} and available_at<=? and (not_after is null or not_after>?)`),
        )
        .statement(claimId, now, ...ids, now, fixedNow ?? new Date().toISOString()),
    confirmedIds: async (claimId, ids) => {
      const db = orm(database);
      const confirmed = await db
        .table("queue_job_records")
        .selectRaw("id")
        .whereRaw(
          `id in (${sqlPlaceholders(ids.length)}) and status='dispatching' and dispatch_claim_id=?`,
        )
        .statement(...ids, claimId)
        .all<{ id: string }>();
      return confirmed.results.map((item) => item.id);
    },
    deferStatement: (claimId, status, ids) =>
      orm(database)
        .table("queue_job_records")
        .updateRaw("status=?,dispatch_claim_id=null")
        .whereRaw(`id in (${sqlPlaceholders(ids.length)}) and status='dispatching' and dispatch_claim_id=?`)
        .statement(status, ...ids, claimId),
    dispatchedStatement: (claimId, ids) =>
      orm(database)
        .table("queue_job_records")
        .updateRaw(
          "status='dispatched',dispatch_claim_id=null,dispatched_at=?,error_message=null,updated_at=?",
        )
        .whereRaw(
          `id in (${sqlPlaceholders(ids.length)}) and status='dispatching' and dispatch_claim_id=?`,
        )
        .statement(now, now, ...ids, claimId),
    failedStatement: (claimId, ids, message) =>
      orm(database)
        .table("queue_job_records")
        .updateRaw("status='dispatch_failed',dispatch_claim_id=null,error_message=?,updated_at=?")
        .whereRaw(
          `id in (${sqlPlaceholders(ids.length)}) and status='dispatching' and dispatch_claim_id=?`,
        )
        .statement(message, now, ...ids, claimId),
    envelope: (row) => ({
      kind: "job",
      delivery: "persistent",
      jobId: row.id,
      traceId: row.trace_id ?? `job:${row.id}`,
    }),
  });
}

export async function selectFairQueueJobs(
  database: Database,
  now: string,
  limit: number,
  excludedQueueKeys: readonly string[],
  dispatchQueueKeys?: readonly string[],
) {
  const fairOrder = `case when lane<=${BACKGROUND_FAIR_LANE} then 0 else 1 end,available_at,created_at,id`;
  const scope = catchupQueueScope(dispatchQueueKeys, excludedQueueKeys);
  const filter = `available_at<=? and (not_after is null or not_after>?) and ${scope}`;
  const values = [now, now];
  const page = chronologicalCandidates(database, "queue_job_records",
    "id,queue_key,trace_id,status,job_key,available_at,created_at", queueJobReadyPredicate, filter, values, limit);
  const prefix = await database.prepare(
    `select id,queue_key,trace_id,status,count(*) over (partition by job_key) as group_size from (${page.sql}) page order by available_at,created_at,id`,
  ).bind(...page.values).all<{
    id: string; queue_key: string; status: string; trace_id?: string | null; group_size: number;
  }>();
  if (prefix.results.every(row => Number(row.group_size) <= BACKGROUND_FAIR_LANE)) {
    return prefix.results.map(({ id, queue_key, trace_id, status }) => ({ id, queue_key, trace_id, status }));
  }
  const db = orm(database);
  const selected = await db
    .table(
      fromExpression(
        `(select id,queue_key,trace_id,status,available_at,created_at,row_number() over (partition by job_key order by available_at,created_at,id) as lane from queue_job_records where ${queueJobReadyPredicate} and ${filter}) ranked`,
      ),
    )
    .selectRaw("id,queue_key,trace_id,status")
    .orderByRaw(fairOrder)
    .limitRaw("?")
    .statement(...values, limit)
    .all<{ id: string; queue_key: string; status: string; trace_id?: string | null }>();
  return selected.results;
}

function sqlPlaceholders(count: number) {
  return Array.from({ length: count }, () => "?").join(",");
}
