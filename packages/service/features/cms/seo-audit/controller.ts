import { orm } from "@platform/database/builder.ts";
import { siteConfiguration } from "./configuration.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { defineValidator } from "../../../common/route/validator.ts";
import { auditPlan, entryPageTargets, inspectEntryPage, recheckLatestUrl, startAudit } from "./work.ts";
import { auditOverview, latestRuleReport } from "./report.ts";

import { startRecheck } from "./recheck.ts";
import { auditPageUrl, usesLocalPreview } from "./preview.ts";
import { auditRules } from "./rules.ts";

const validator = defineValidator(s => ({
  report: s.object({ page: s.single(s.string().max(8)).optional(),
    rule: s.single(s.enum(auditRules)) }),
  run: s.object({ id: s.string().uuid() }),
  versions: s.object({ pageId: s.single(s.string().uuid()) }),
  inspect: s.object({ pageId: s.string().uuid(), url: s.string().min(1) }),
  recheckUrl: s.object({ url: s.string().min(1) }),
  recheck: s.object({ rule: s.enum(auditRules).optional() }),
}));
export async function configuration(ctx: RequestContext) {
  return ctx.json(await siteConfiguration(await ctx.app.database()));
}
export async function overview(ctx: RequestContext) {
  return ctx.json(await auditOverview(await ctx.app.database()));
}
export async function details(ctx: RequestContext) {
  const query = ctx.parse(validator.report, ctx.query, "query");
  const page = Number(query.page ?? 1);
  if (!Number.isSafeInteger(page) || page < 1) ctx.fail(400, "invalid_page", "Invalid page number");
  const result = await latestRuleReport(await ctx.app.database(), page, query.rule);
  const localPreview = usesLocalPreview(ctx.app);
  return ctx.json({ ...result, items: result.items.map(item => ({ ...item, openUrl: auditPageUrl(item.url, localPreview) })) });
}
export async function start(ctx: RequestContext) {
  const db = await ctx.app.database();
  const queries = orm(db);
  const running = await queries
    .table("cms_seo_audit_runs")
    .select("id")
    .where("active_slot", 1)
    .first<{ id: string }>();
  if (running) return ctx.json(running);
  const localPreview = usesLocalPreview(ctx.app);
  const targets = await auditPlan(db, localPreview);
  if (!targets.length) ctx.fail(400, "audit_no_domains", "No active public domain to audit.");
  return ctx.json({ id: await startAudit(db, await ctx.app.queue(), targets, localPreview) });
}
export async function cancel(ctx: RequestContext) {
  const input = ctx.parse(validator.run, ctx.body, "body");
  await orm(await ctx.app.database())
    .table("cms_seo_audit_runs")
    .where("id", input.id)
    .where("state", "running")
    .update({ state: "cancelled", active_slot: null })
    .run();
  return ctx.json({ id: input.id });
}
export async function versions(ctx: RequestContext) {
  const { pageId } = ctx.parse(validator.versions, ctx.query, "query");
  const localPreview = usesLocalPreview(ctx.app);
  const targets = await entryPageTargets(await ctx.app.database(), pageId, undefined, localPreview);
  if (!targets.length) ctx.fail(404, "audit_outside_scope", "This page has no public URL eligible for an SEO audit.");
  return ctx.json(targets.map(({ url, locale }) => ({ url, locale, openUrl: auditPageUrl(url, localPreview) })));
}

export async function inspect(ctx: RequestContext) {
  const { pageId, url } = ctx.parse(validator.inspect, ctx.body, "body");
  const result = await inspectEntryPage(await ctx.app.database(), pageId, url, ctx.signal, usesLocalPreview(ctx.app));
  if (!result) ctx.fail(404, "audit_outside_scope", "This page has no public URL eligible for an SEO audit.");
  return ctx.json(result);
}

export async function recheck(ctx: RequestContext) {
  const { rule } = ctx.parse(validator.recheck, ctx.body ?? {}, "body");
  const status = await startRecheck(await ctx.app.database(), await ctx.app.queue(), rule, usesLocalPreview(ctx.app));
  if (status === "busy") ctx.fail(409, "audit_rechecking", "Rechecking issues");
  return ctx.json({});
}

export async function recheckUrl(ctx: RequestContext) {
  const { url } = ctx.parse(validator.recheckUrl, ctx.body, "body");
  if (!await recheckLatestUrl(await ctx.app.database(), url, ctx.signal, usesLocalPreview(ctx.app))) {
    ctx.fail(404, "audit_page_missing", "Audited page not found");
  }
  return ctx.json({ url });
}
