import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { PersistentJobPlan, Queue } from "@service/common/queue/model/contracts.ts";
import { startRecheck, recheckStep } from "@service/features/cms/seo-audit/recheck.ts";
import { auditOverview, latestRuleReport, reportPage } from "@service/features/cms/seo-audit/report.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { configTables } from "@service/common/config/tables.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { createCmsThemeService } from "@service/features/cms/theme/service.ts";
import { siteConfiguration } from "@service/features/cms/seo-audit/configuration.ts";
import { auditStep, startAudit } from "@service/features/cms/seo-audit/work.ts";
import { splitSql } from "../scripts/db/run.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";
import { testDouble } from "./test-double.ts";

test("D1 pages issue results by rule and removes all report rows when the scan is replaced", async t => {
  const worker = new Miniflare({ workers: [{ config: {
    name: "seo-audit-d1", compatibilityDate: "2025-01-01",
    manifest: { mainModule: "index.js", modulesRoot: "/", modules: {
      "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" },
    } },
    env: { DB: { type: "d1", id: crypto.randomUUID() } },
  } }] });
  t.after(() => worker.dispose());
  const db = withD1ParameterLimit(createWorkersD1Database(await worker.getD1Database("DB")));
  for (const sql of splitSql(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables]), "schema")) {
    await db.prepare(sql).run();
  }
  const site = await createCmsSiteService(db).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
    domains: [{host: "audit.example", canonicalPolicy: "independent"}] });
  await createCmsThemeService(db).createInitial(site.id, "Audit theme");
  const health = await siteConfiguration(db);
  assert.equal(health.find(row => row.key === "home")?.status, "issue");
  assert.equal(health.find(row => row.key === "templates")?.status, "healthy");
  const queue = testDouble<Queue>({
    prepare: async () => testDouble<PersistentJobPlan>({ statements: [] }), dispatch: async () => {},
  });
  const pages = Array.from({ length: 41 }, (_, i) => ({
    kind: "page" as const, url: "https://audit.example/" + i, alternates: [], parent: null,
  }));
  assert.deepEqual(await latestRuleReport(db, 1, "Unexpected redirect"), { run: null, items: [] });
  const run = await startAudit(db, queue, pages);
  const request = async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /");
    const html = '<html lang="en"><title>' + input + '</title><link rel="canonical" href="' + input +
      '"><h1>Page</h1><img src="/first"><img src="/second"><a href="/new">New</a>';
    return new Response(html, { headers: { "content-type": "text/html" } });
  };
  for (let ordinal = 0; ordinal < 42; ordinal++) await auditStep(db, queue, run, ordinal, undefined, { request });
  const report = await auditOverview(db);
  assert.equal(report.current?.state, "complete");
  assert.equal(report.current?.scanned, 42);
  assert.equal(report.current.score, 0);
  assert.equal(report.checks.find(item => item.rule === "Missing image alt attribute")?.count, 42);
  await db.prepare("update cms_seo_audit_metadata set signals=json_set(signals,'$.titleLength',71,'$.descriptionLength',99,'$.responseMs',1001,'$.followLinks',json_array(?)) where run_id=? and ordinal=0")
    .bind(pages[1]!.url, run).run();
  for (const rule of ["Review title length", "Review description length", "Review HTML response time", "Review single incoming link"] as const) {
    const details = await latestRuleReport(db, 1, rule);
    assert.ok(details.items.some(item => item.ordinal === (rule === "Review single incoming link" ? 1 : 0) &&
      item.findings.some(finding => finding.rule === rule && finding.evidence)));
  }
  const first = await latestRuleReport(db, 1, "Missing image alt attribute");
  const last = await latestRuleReport(db, 2, "Missing image alt attribute");
  assert.equal(first.run?.matched, 42);
  assert.equal(last.run?.matched, 42);
  assert.equal((await latestRuleReport(db, 3, "Missing image alt attribute")).run?.matched, 42);
  assert.equal(first?.items.length, 40);
  assert.deepEqual(last?.items.map(item => item.ordinal), [40,41]);
  assert.equal(last.items[0]?.findings.filter(f => f.rule === "Missing image alt attribute").length, 2);
  type Step = Parameters<typeof recheckStep>[2];
  const steps: Step[] = [];
  const rechecks = testDouble<Queue>({
    prepare: async input => testDouble<PersistentJobPlan>({ statements: [], receipt: testDouble<PersistentJobPlan["receipt"]>({ jobId: JSON.stringify(input.payload) }) }),
    dispatch: async plan => { steps.push(JSON.parse(plan.receipt.jobId)); },
  });
  await startRecheck(db, rechecks, "Unexpected redirect");
  assert.equal(steps.length, 0);
  await db.prepare("update cms_seo_audit_pages set issues=?,issue_count=1 where run_id=? and ordinal=0")
    .bind(JSON.stringify([{ rule: "Unexpected redirect", evidence: "302" }]), run).run();
  await startRecheck(db, rechecks, "Unexpected redirect");
  await recheckStep(db, rechecks, steps.shift()!);
  assert.equal(steps.length, 0);
  assert.equal((await latestRuleReport(db, 1, "Unexpected redirect")).items.length, 0);
  assert.equal((await auditOverview(db)).checks.find(row => row.rule === "Missing image alt attribute")?.count, 41);
  await startRecheck(db, rechecks);
  assert.equal(await startRecheck(db, rechecks, "Missing image alt attribute"), "busy");
  assert.equal(steps.length, 1);
  const firstStep = steps.shift()!;
  assert.equal((await auditOverview(db)).current?.rechecking, true);
  await recheckStep(db, rechecks, firstStep);
  await recheckStep(db, rechecks, firstStep);
  assert.equal(steps.length, 1);
  assert.equal(steps[0]?.position, 1);
  const next = await startAudit(db,queue,pages);
  assert.notEqual(next,run);
  await recheckStep(db, rechecks, steps.shift()!);
  assert.equal(steps.length, 0);
  assert.equal((await auditOverview(db)).current?.rechecking, false);
  const latest = await latestRuleReport(db, 1, "Missing image alt attribute");
  assert.equal(latest.run?.id, next);
  assert.deepEqual(latest.items, []);
  assert.equal(await reportPage(db,run,1,false),null);
  for (const table of ["cms_seo_audit_pages", "cms_seo_audit_metadata"]) {
    assert.equal(await db.prepare("select 1 from " + table + " where run_id=?").bind(run).first(),null);
  }
});
