import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { RequestContext } from "../route/controller.ts";
import { defineValidator } from "../route/validator.ts";

const tables = { checkouts: "payment_checkout", charges: "payment_charge", refunds: "payment_refund", subscriptions: "payment_subscription", webhooks: "payment_webhook", operations: "payment_operation" } as const;
const validator = defineValidator((s) => ({ query: s.object({
  kind: s.single(s.enum(["checkouts", "charges", "refunds", "subscriptions", "webhooks", "operations"] as const)).optional(),
  mode: s.single(s.enum(["test", "live"] as const)).optional(),
  account: s.single(s.string().trim().min(1).max(255)).optional(),
  id: s.single(s.string().trim().min(1).max(255)).optional(),
  status: s.single(s.string().trim().min(1).max(64)).optional(),
  reconciliation: s.single(s.enum(["needed", "clear"] as const)).optional(),
}) }));

export async function readPaymentStatistics(ctx: RequestContext) {
  if (ctx.state.auth?.audience !== "admin") ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  const input = ctx.parse(validator.query, ctx.query, "query");
  if (input.reconciliation && input.kind && input.kind !== "checkouts" && input.kind !== "subscriptions") ctx.fail(400, "payment_invalid", "Reconciliation filters require checkouts or subscriptions");
  if (!input.kind && (input.account || input.id || input.status || input.reconciliation)) ctx.fail(400, "payment_invalid", "Record filters require a payment record kind");
  const db = await ctx.app.database();
  const kinds = input.kind ? [input.kind] : Object.keys(tables) as (keyof typeof tables)[];
  const filter = (kind: keyof typeof tables) => {
    const clauses: string[] = [], values: string[] = [];
    for (const key of ["mode", "account", "id", "status"] as const) if (input[key]) { clauses.push(`${key}=?`); values.push(input[key]!); }
    if (input.reconciliation && ["checkouts", "subscriptions"].includes(kind)) clauses.push(input.reconciliation === "needed" ? "reconcile_error is not null and reconcile_error<>''" : "(reconcile_error is null or reconcile_error='')");
    return { where: clauses.length ? ` where ${clauses.join(" and ")}` : "", values };
  };
  const stateQueries = kinds.map((kind) => {
    const { where, values } = filter(kind);
    const review = ["checkouts", "subscriptions"].includes(kind) ? "sum(case when reconcile_error is not null and reconcile_error<>'' then 1 else 0 end)" : "0";
    const queries = orm(db);
    return queries
      .table(fromExpression(`${tables[kind]}${where}`))
      .selectRaw(`status,count(*) as count,${review} as review`)
      .groupByRaw("status")
      .orderByRaw("status")
      .statement(...values);
  });
  const groupsOf = (states: readonly { results?: readonly unknown[] }[]) => Object.fromEntries(kinds.map((kind, index) => [kind, (states[index]?.results ?? []).map((value) => {
    const row = value as { status: string; count: unknown; review: unknown };
    return { status: row.status, count: Number(row.count), review: Number(row.review) };
  })]));
  if (input.kind) return ctx.json({ groups: groupsOf(await db.batch(stateQueries)) });
  const modeWhere = input.mode ? " and mode=?" : "", values = input.mode ? [input.mode] : [];
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const from = new Date(today.getTime() - 29 * 86400000).toISOString();
  const end = new Date(today.getTime() + 86400000).toISOString();
  const queries = orm(db);
  const [money, trend, providers, ...states] = await db.batch([
    queries
      .table("payment_charge")
      .selectRaw(
        "mode,currency,count(*) as count,sum(1.0 * amount) as received,sum(1.0 * refunded_amount) as refunded,sum(1.0 * refund_reserved) as reserved",
      )
      .whereRaw(`status='succeeded'${modeWhere}`)
      .groupByRaw("mode,currency")
      .orderByRaw("mode,currency")
      .statement(...values),
    queries
      .table("payment_charge")
      .selectRaw("'charges' as kind,substr(created_at,1,10) as day,count(*) as count")
      .whereRaw(`status='succeeded'${modeWhere} and created_at>=? and created_at<?`)
      .groupByRaw("substr(created_at,1,10)")
      .unionRaw(
        `all select 'refunds' as kind,substr(created_at,1,10) as day,count(*) as count from payment_refund where status='succeeded'${modeWhere} and created_at>=? and created_at<? group by substr(created_at,1,10)`,
      )
      .statement(...values, from, end, ...values, from, end),
    queries
      .table("payment_charge")
      .selectRaw("driver,count(*) as count")
      .whereRaw(`status='succeeded'${modeWhere}`)
      .groupByRaw("driver")
      .orderByRaw("count(*) desc,driver")
      .statement(...values),
    ...stateQueries,
  ]);
  const safeAmount = (value: unknown) => value != null && Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
  return ctx.json({ groups: groupsOf(states), from: from.slice(0, 10), to: today.toISOString().slice(0, 10), money: (money?.results ?? []).map((value) => {
    const row = value as Record<string, unknown>;
    return { mode: row.mode, currency: row.currency, count: Number(row.count), received: safeAmount(row.received), refunded: safeAmount(row.refunded), reserved: safeAmount(row.reserved) };
  }), trend: (trend?.results ?? []).map((value) => { const row = value as Record<string, unknown>; return { kind: row.kind, day: row.day, count: Number(row.count) }; }), providers: (providers?.results ?? []).map((value) => { const row = value as Record<string, unknown>; return { driver: row.driver, count: Number(row.count) }; }) });
}
