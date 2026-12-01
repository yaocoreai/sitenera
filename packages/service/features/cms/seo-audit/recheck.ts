import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { s } from "@platform/schema/index.ts";
import { isDatabaseConstraintError } from "../../../common/database/error.ts";
import type { Queue } from "../../../common/queue/model/contracts.ts";
import { defineJob } from "../../../common/queue/service.ts";
import { recheckTargets } from "./report.ts";
import type { AuditRule } from "./rules.ts";
import { recheckPage } from "./work.ts";

export const recheckJob = defineJob({
  key: "cms.seo.recheck", revision: 1, delivery: "persistent", defaultQueueKey: "default",
  payloadVersion: 1, maxAttempts: 3, replaySafety: "idempotent",
  payload: s.object({ runId: s.string().uuid(), token: s.string().uuid(), position: s.integer().min(0), localPreview: s.boolean().optional() }),
});

export async function startRecheck(db: Database, queue: Queue, rule?: AuditRule, localPreview = false) {
  const targets = await recheckTargets(db, rule);
  if (!targets?.ordinals.length) return "empty";
  const { runId, ordinals } = targets;
  const token = crypto.randomUUID();
  const first = await queue.prepare({ job: recheckJob, payload: { runId, token, position: 0, ...(localPreview && { localPreview: true }) } });
  try {
    const queries = orm(db);
    await db.batch([
      queries
        .table("cms_seo_audit_rechecks")
        .where("run_id", runId)
        .where("position", "<", 0)
        .delete()
        .statement(),
      queries
        .table("cms_seo_audit_rechecks")
        .insertUsing(
          ["run_id", "token", "ordinals", "position"],
          "select id,?,?,0 from cms_seo_audit_runs where id=?",
          token,
          JSON.stringify(ordinals),
          runId,
        )
        .statement(),
      ...first.statements,
    ]);
  } catch (error) {
    const queries = orm(db);
    if (isDatabaseConstraintError(error, "unique") &&
      await queries
        .table("cms_seo_audit_rechecks")
        .selectRaw("1 as present")
        .whereRaw("run_id=?", runId)
        .first()) return "busy";
    throw error;
  }
  await queue.dispatch(first);
  return "started";
}

type Step = { runId: string; token: string; position: number; localPreview?: boolean };

export async function recheckStep(db: Database, queue: Queue, step: Step, signal?: AbortSignal) {
  const { runId, token, position } = step;
  const queries = orm(db);
  const task = await queries
    .table("cms_seo_audit_rechecks")
    .select("ordinals")
    .where("run_id", runId)
    .where("token", token)
    .where("position", position)
    .first<{ ordinals: string }>();
  if (!task) return;
  const ordinals: number[] = JSON.parse(task.ordinals);
  await recheckPage(db, runId, ordinals[position]!, signal, step.localPreview);
  signal?.throwIfAborted();
  if (position + 1 === ordinals.length) {
    const queries = orm(db);
    await queries
      .table("cms_seo_audit_rechecks")
      .where("run_id", runId)
      .where("token", token)
      .where("position", position)
      .delete()
      .run();
    return;
  }
  const next = await queue.prepare({ job: recheckJob, payload: { ...step, position: position + 1 } });
  await db.batch([
    queries
      .table("cms_seo_audit_rechecks")
      .where("run_id", runId)
      .where("token", token)
      .where("position", position)
      .update({ position: position + 1 })
      .statement(),
    ...next.statements,
  ]);
  await queue.dispatch(next);
}
