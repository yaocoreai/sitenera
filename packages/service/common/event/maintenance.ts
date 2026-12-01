import { catchupQueueScope, chronologicalCandidates } from "../queue/service.ts";
import { detailText, log } from "@platform/log/index.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr, Expression } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { eventDeliveryReadyPredicate } from "./tables.ts";
import { settleEventDeliveries } from "./aggregate.ts";
import type { EventSubscriberDefinition } from "./definition.ts";
import { catchupClaimPredicate, dispatchPersistentCatchup } from "../queue/service.ts";
import type { BackgroundPersistenceDependencies } from "../queue/service.ts";
import {
  backgroundRecoverableFirst,
  backgroundStaleLease,
  backgroundStaleDispatch,
  backgroundWaitingStatuses,
  observedBackgroundAttempt,
  storedReplaySafety,
  unreadableInstant,
} from "../queue/service.ts";
import { tryResolveBackgroundDefinition } from "../queue/service.ts";
import { BACKGROUND_DISPATCH_STALE_MS, BACKGROUND_FAIR_LANE } from "../queue/service.ts";

const waitingStatuses = backgroundWaitingStatuses;
const recoverableFirst = backgroundRecoverableFirst;
const staleLease = backgroundStaleLease;

export function readyEventDeliveryCountQuery(database: Database, now: string, queueKeys?: readonly string[]) {
  const db = orm(database);
  const ready = db
    .table("event_deliveries")
    .count("ready")
    .where(new Expression(() => eventDeliveryReadyPredicate))
    .where("available_at", "<=", now);
  return queueKeys === undefined ? ready : ready.where(new Expression(() => catchupQueueScope(queueKeys)));
}

export function prepareNormalizeEventAvailableAt(
  database: Database,
  now: string,
  limit: number,
) {
  const db = orm(database);
  return db
    .table("event_deliveries")
    .updateRaw("available_at=?")
    .whereRaw(
      `id in (select id from (select id from event_deliveries where status in ${waitingStatuses} and ${unreadableInstant("available_at")} order by case when status='running' then 0 when status in ('dispatching','dispatched') then 1 else 2 end, id limit ?) as selected)`,
    )
    .statement(now, limit);
}

export async function recoverStaleEventDeliveries(
  database: Database,
  now: string,
  limit: number,
  resolveSubscriber: (key: string) => Promise<EventSubscriberDefinition | undefined>,
) {
  const before = new Date(Date.parse(now) - BACKGROUND_DISPATCH_STALE_MS).toISOString();
  const db = orm(database);
  const deliveries = (
    await db
      .table("event_deliveries")
      .selectRaw(
        "id,event_id,subscriber_key,status,current_attempt_id,retry_limit,attempt_count," +
        "(select replay_safety from event_delivery_attempts where id=event_deliveries.current_attempt_id and delivery_id=event_deliveries.id) as replay_safety",
      )
      .whereRaw(
        `(${backgroundStaleDispatch} or (status='running' and ${staleLease}))`,
      )
      .orderByRaw(`${recoverableFirst},updated_at,id`)
      .limitRaw("?")
      .statement(before, before, now, limit)
      .all<{
        id: string;
        event_id: string;
        subscriber_key: string;
        status: string;
        current_attempt_id?: string;
        replay_safety: string | null;
        retry_limit: number;
        attempt_count: number;
      }>()
  ).results;
  let recovered = 0;
  const deliveryGroups: { transition: string; statements: ReturnType<Database["prepare"]>[] }[] = [];
  const terminalEventIds = new Set<string>();
  for (const row of deliveries) {
    let replaySafety = storedReplaySafety(row.replay_safety);
    if (row.status === "running" && row.replay_safety == null) {
      const resolved = await tryResolveBackgroundDefinition(
        "subscriber", row.subscriber_key, () => resolveSubscriber(row.subscriber_key),
      );
      if (!resolved.ok) continue;
      replaySafety = resolved.value?.replaySafety ?? "manual";
    }
    const unknown = row.status === "running" && replaySafety === "manual";
    const exhausted =
      row.status === "running" &&
      !unknown &&
      Number(row.attempt_count) >= Number(row.retry_limit);
    const deliveryStatus = unknown
      ? "unknown_outcome"
      : exhausted
        ? "dead_letter"
        : "consume_failed";
    const db = orm(database);
    const observed = observedBackgroundAttempt(row.current_attempt_id);
    const statements = [
      db
        .table("event_deliveries")
        .updateRaw(
          "available_at=case when status='running' then ? else available_at end,status=?,current_attempt_id=null,lease_until=null,error_message=?,updated_at=?",
        )
        .whereRaw(
          `id=? and status=? and ${observed.predicate} and (${backgroundStaleDispatch} or (status='running' and ${staleLease}))`,
        )
        .statement(
          now,
          deliveryStatus,
          exhausted ? "Stale execution reached its retry limit" : "Stale execution recovered",
          now,
          row.id,
          row.status,
          ...observed.bindings,
          before,
          before,
          now,
        ),
    ];
    if (row.current_attempt_id) {
      const db = orm(database);
      statements.push(
        db
          .table("event_delivery_attempts")
          .where(
            expr.all(
              expr.eq(expr.col("id"), row.current_attempt_id),
              expr.eq(expr.col("status"), "running"),
              db
                .table("event_deliveries")
                .project(expr.number(1))
                .where(
                  expr.all(
                    expr.eq(expr.col("id"), row.id),
                    expr.eq(expr.col("status"), deliveryStatus),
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
    if (unknown || exhausted) terminalEventIds.add(row.event_id);
    deliveryGroups.push({ transition: `${row.status}_to_${deliveryStatus}`, statements });
  }
  if (deliveryGroups.length) {
    const recoveredDeliveries = await settleEventDeliveries(
      database, [...terminalEventIds], deliveryGroups.flatMap(group => group.statements),
    );
    let offset = 0;
    const transitions: Record<string, number> = {};
    for (const group of deliveryGroups) {
      const changed = Number(recoveredDeliveries[offset]?.rowsWritten ?? 0);
      if (changed) transitions[group.transition] = (transitions[group.transition] ?? 0) + changed;
      recovered += changed;
      offset += group.statements.length;
    }
    if (recovered) log.info({ module: "event", feature: "stale-recovery", message: detailText(transitions) });
  }
  return { recovered, selected: deliveries.length };
}

export async function reconcileTerminalEventLogs(database: Database, limit: number) {
  const now = new Date().toISOString();
  const db = orm(database);
  const updated = await db
    .table("event_log")
    .updateRaw(
      "status=case when exists(select 1 from event_deliveries where event_id=event_log.id and status='unknown_outcome') then 'unknown_outcome' when exists(select 1 from event_deliveries where event_id=event_log.id and status='dead_letter') then 'failed' else 'completed' end,terminal_at=?,cleanup_due_at=case when not exists(select 1 from event_deliveries where event_id=event_log.id and status in ('dead_letter','unknown_outcome')) then ? else null end",
      now,
      now,
    )
    .whereRaw(
      "id in (select id from (select id from event_log where status='recorded' and exists(select 1 from event_deliveries where event_id=event_log.id) and not exists(select 1 from event_deliveries where event_id=event_log.id and status not in ('completed','dead_letter','unknown_outcome')) limit ?) as selected)",
      limit,
    )
    .run();
  return Number(updated.rowsWritten ?? 0);
}

export async function dispatchReadyEventDeliveries(
  dependencies: BackgroundPersistenceDependencies,
  now: string,
  limit: number,
  signal?: AbortSignal,
  drain?: {
    drainUntilMs?: number;
    failedQueueKeys: Set<string>;
    stop: { current: boolean };
  },
) {
  const database = await dependencies.getDatabase();
  return dispatchPersistentCatchup({
    module: "event",
    database,
    transport: dependencies.getQueueTransport(),
    now,
    limit,
    signal,
    drain,
    selectRows: (excluded, batchLimit) => selectFairEventDeliveries(database, now, batchLimit, excluded, dependencies.dispatchQueueKeys),
    claimStatement: (claimId, ids) =>
      orm(database)
        .table("event_deliveries")
        .updateRaw("status='dispatching',dispatch_claim_id=?,updated_at=?")
        .whereRaw(
          catchupClaimPredicate(database, ids.length, `${eventDeliveryReadyPredicate} and available_at<=?`),
        )
        .statement(claimId, now, ...ids, now),
    confirmedIds: async (claimId, ids) => {
      const db = orm(database);
      const confirmed = await db
        .table("event_deliveries")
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
        .table("event_deliveries")
        .updateRaw("status=?,dispatch_claim_id=null")
        .whereRaw(`id in (${sqlPlaceholders(ids.length)}) and status='dispatching' and dispatch_claim_id=?`)
        .statement(status, ...ids, claimId),
    dispatchedStatement: (claimId, ids) =>
      orm(database)
        .table("event_deliveries")
        .updateRaw(
          "status='dispatched',dispatch_claim_id=null,dispatched_at=?,error_message=null,updated_at=?",
        )
        .whereRaw(
          `id in (${sqlPlaceholders(ids.length)}) and status='dispatching' and dispatch_claim_id=?`,
        )
        .statement(now, now, ...ids, claimId),
    failedStatement: (claimId, ids, message) =>
      orm(database)
        .table("event_deliveries")
        .updateRaw("status='dispatch_failed',dispatch_claim_id=null,error_message=?,updated_at=?")
        .whereRaw(
          `id in (${sqlPlaceholders(ids.length)}) and status='dispatching' and dispatch_claim_id=?`,
        )
        .statement(message, now, ...ids, claimId),
    envelope: (row) => ({
      kind: "event-delivery",
      delivery: "persistent",
      deliveryId: row.id,
      traceId: row.trace_id ?? `event:${row.id}`,
    }),
  });
}

export async function selectFairEventDeliveries(
  database: Database,
  now: string,
  limit: number,
  excludedQueueKeys: readonly string[],
  dispatchQueueKeys?: readonly string[],
) {
  const fairOrder = `case when lane<=${BACKGROUND_FAIR_LANE} then 0 else 1 end,available_at,created_at,id`;
  const scope = catchupQueueScope(dispatchQueueKeys, excludedQueueKeys);
  const filter = `available_at<=? and ${scope}`;
  const values = [now];
  const page = chronologicalCandidates(database, "event_deliveries",
    "id,event_id,queue_key,status,subscriber_key,available_at,created_at", eventDeliveryReadyPredicate, filter, values, limit);
  const prefix = await database.prepare(
    `select page.id,page.queue_key,page.status,event_log.trace_id,event_log.id as parent_id,page.group_size
     from (select candidates.*,count(*) over (partition by subscriber_key) as group_size from (${page.sql}) candidates) page
     left join event_log on event_log.id=page.event_id order by page.available_at,page.created_at,page.id`,
  ).bind(...page.values).all<{
    id: string; queue_key: string; status: string; trace_id?: string | null; parent_id: string | null; group_size: number;
  }>();
  if (prefix.results.every(row => Number(row.group_size) <= BACKGROUND_FAIR_LANE)) {
    return prefix.results.filter(row => row.parent_id != null)
      .map(({ id, queue_key, trace_id, status }) => ({ id, queue_key, trace_id, status }));
  }
  const db = orm(database);
  const selected = await db
    .table(
      fromExpression(
        `(select id,event_id,queue_key,status,available_at,created_at,lane from (select id,event_id,queue_key,status,available_at,created_at,row_number() over (partition by subscriber_key order by available_at,created_at,id) as lane from event_deliveries where ${eventDeliveryReadyPredicate} and ${filter}) ranked order by ${fairOrder} limit ?) top_rows`,
      ),
    )
    .selectRaw("top_rows.id as id,top_rows.queue_key as queue_key,top_rows.status as status,event_log.trace_id as trace_id")
    .joinRaw("join event_log on event_log.id=top_rows.event_id")
    .orderByRaw(
      `case when top_rows.lane<=${BACKGROUND_FAIR_LANE} then 0 else 1 end,top_rows.available_at,top_rows.created_at,top_rows.id`,
    )
    .statement(...values, limit)
    .all<{ id: string; queue_key: string; status: string; trace_id?: string | null }>();
  return selected.results;
}

function sqlPlaceholders(count: number) {
  return Array.from({ length: count }, () => "?").join(",");
}
