import { fromExpression } from "@platform/database/clauses.ts";
import { expr, Expression } from "@platform/database/expression.ts";
import { jsonRecord } from "@platform/database/json-table.ts";
import { inboundPages } from "./inbound.ts";
import { orm } from "@platform/database/builder.ts";
import { auditRules, isAuditReview, productSnippetEligibilityRule, siteOnlyAuditRules, type AuditRule } from "./rules.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Finding, Signals } from "./inspect.ts";
import { descriptionLengthRange, htmlResponseTimeLimit, pageMetricFindings, titleLengthRange } from "./page-metrics.ts";

type Run = { id: string; state: string; started_at: string; completed_at: string | null; total: number; failure: string | null };
const columns = "id,state,started_at,completed_at,total,failure";
const duplicates = `left join (select title,count(*) as copies from cms_seo_audit_pages
  where run_id=? and title is not null and title<>'' group by title having count(*)>1) d on d.title=p.title
  left join (select ordinal,description,
      case when description<>'' then nullif(count(*) over (partition by description),1) end as copies,
      cast(json_extract(signals,'$.indexable') as integer) as indexable,
      cast(json_extract(signals,'$.titleLength') as integer) as title_length,
      cast(json_extract(signals,'$.descriptionLength') as integer) as description_length,
      case when (json_extract(signals,'$.responseMs')>1000) then 1 else 0 end as slow_response
    from cms_seo_audit_metadata where run_id=?) m on m.ordinal=p.ordinal
  left join (select link.value as url,count(distinct src.ordinal) as sources from cms_seo_audit_metadata src,
    json_each(json_extract(src.signals,'$.followLinks')) link where src.run_id=(select id from cms_seo_audit_runs where id=? and state='complete') group by link.value) inbound on inbound.url=p.url
  join cms_seo_audit_runs run on run.id=p.run_id`;

export async function runSummary(db: Database, run: Run, rule?: AuditRule) {
  const queries = orm(db);
  const titles = new Expression(context => {
    const title = expr.binaryText(expr.col("title")).render(context);
    return `(select ${title} as title,count(*) as copies from cms_seo_audit_pages
      where run_id=${context.bind(run.id)} and ${title}<>'' group by ${title} having count(*)>1)`;
  });
  const metadata = new Expression(context => {
    const { field, join } = jsonRecord(context, "signals", "signal", {
      indexable: "boolean", titleLength: "integer", descriptionLength: "integer", responseMs: "number",
    });
    const description = expr.binaryText(expr.col("description")).render(context);
    return `(select ordinal,case when ${description}<>'' then nullif(count(*) over (partition by ${description}),1) end as copies,
      ${field("indexable")} as indexable, ${field("titleLength")} as title_length,
      ${field("descriptionLength")} as description_length, case when ${field("responseMs")}>${htmlResponseTimeLimit} then 1 else 0 end as slow_response
      from cms_seo_audit_metadata ${join} where run_id=${context.bind(run.id)})`;
  });
  const inbound = await inboundPages(db, run.id);
  const counts = await queries.table("cms_seo_audit_pages").as("p")
    .join(titles, "d", expr.eq(expr.col("d.title"), expr.col("p.title")), "left")
    .join(metadata, "m", expr.eq(expr.col("m.ordinal"), expr.col("p.ordinal")), "left")
    .join(inbound, "inbound", expr.eq(expr.col("inbound.url"), expr.col("p.url")), "left")
    .join("cms_seo_audit_runs", "run", expr.eq(expr.col("run.id"), expr.col("p.run_id")))
    .where(expr.eq(expr.col("p.run_id"), run.id))
    .project(new Expression(() => `count(p.checked_at) as checked,
      coalesce(sum(case when ${issueCount}>0 then 1 else 0 end),0) as affected,
      coalesce(sum(${issueCount}),0) as findings,
      count(case when ${rule ? ruleCondition(rule) : "1=1"} then 1 end) as matched`))
    .first<{ checked: number; affected: number; findings: number; matched: number }>();
  return { ...run, checked: Number(counts?.checked), affected: Number(counts?.affected), findings: Number(counts?.findings), matched: Number(counts?.matched) };
}

const measurable = {
  "Review title length": `m.title_length between 1 and ${titleLengthRange.min - 1} or m.title_length>${titleLengthRange.max}`,
  "Review description length": `m.description_length between 1 and ${descriptionLengthRange.min - 1} or m.description_length>${descriptionLengthRange.max}`,
  "Review HTML response time": "m.slow_response=1",
  "Review single incoming link": "run.state='complete' and inbound.sources=1",
} as const;

function ruleCondition(rule: AuditRule) {
  if (Object.hasOwn(measurable, rule)) return "(m.indexable=1 and (" + measurable[rule as keyof typeof measurable] + "))";
  if (rule === "Duplicate title") return "d.copies is not null";
  if (rule === "Duplicate description") return "m.copies is not null";
  return `p.issues like '%"rule":"${rule}"%'`;
}

const metricColumns = Object.keys(measurable).map(key => ruleCondition(key as AuditRule));
const issueCount = "(p.issue_count + case when d.copies is null then 0 else 1 end + case when m.copies is null then 0 else 1 end + " +
  metricColumns.map(condition => "case when " + condition + " then 1 else 0 end").join(" + ") + ")";

function latestRun(db: Database) {
  const queries = orm(db);
  return queries
    .table("cms_seo_audit_runs")
    .selectRaw("id,state,started_at,completed_at,total,failure")
    .orderByRaw("started_at desc")
    .limitRaw("1")
    .first<Run>();
}

export async function recheckTargets(db: Database, rule?: AuditRule) {
  const run = await latestRun(db);
  if (!run) return null;
  const queries = orm(db);
  const rows = await queries
    .table(fromExpression(`cms_seo_audit_pages p ${duplicates}`))
    .selectRaw("p.ordinal")
    .whereRaw(
      `p.run_id=? and p.checked_at is not null and ${rule ? ruleCondition(rule) : issueCount + ">0"}`,
    )
    .orderByRaw("p.ordinal")
    .statement(run.id, run.id, run.id, run.id)
    .all<{ ordinal: number }>();
  return { runId: run.id, ordinals: rows.results.map(row => row.ordinal) };
}

export async function auditOverview(db: Database) {
  const run = await latestRun(db);
  const eligible = "p.kind='page' and (p.checked_at is null or p.status_code is not null or p.issue_count>0)";
  const queries = orm(db);
  const totals = run && await queries
    .table(fromExpression(`cms_seo_audit_pages p ${duplicates}`))
    .selectRaw(
      `count(case when ${eligible} then 1 end) as pages,
        count(case when ${eligible} then p.checked_at end) as scanned,
        count(case when ${eligible} and p.checked_at is not null and d.copies is null and m.copies is null
          and not exists(select 1 from json_each(p.issues) item where json_extract(item.value,'$.rule') not like 'Review %'
            or json_extract(item.value,'$.rule')='${productSnippetEligibilityRule}') then 1 end) as healthy,
        ${auditRules.map((rule, i) => `count(case when ${ruleCondition(rule)} then 1 end) as r${i}`).join(",")}`,
    )
    .whereRaw("p.run_id=?")
    .statement(run.id, run.id, run.id, run.id)
    .first<Record<string, number>>();
  const scanned = Number(totals?.scanned ?? 0);
  const task = run && await queries
    .table("cms_seo_audit_rechecks")
    .select("position")
    .where("run_id", run.id)
    .first<{ position: number }>();
  return { current: run && { ...run, rechecking: Boolean(task && task.position >= 0), recheckFailed: task?.position === -1, pages: Number(totals?.pages ?? 0), scanned,
    score: scanned ? Math.round(Number(totals?.healthy) * 100 / scanned) : null },
    checks: auditRules.map((rule,i) => ({ rule, review: isAuditReview(rule), siteOnly: siteOnlyAuditRules.has(rule), count: Number(totals?.["r"+i] ?? 0) })) };
}

export async function reportPage(db: Database, id: string, page: number, issuesOnly: boolean, rule?: AuditRule) {
  const queries = orm(db);
  const run = await queries
    .table("cms_seo_audit_runs")
    .select("id", "state", "started_at", "completed_at", "total", "failure")
    .where("id", id)
    .first<Run>();
  if (!run) return null;
  return readReportPage(db, run, page, issuesOnly, rule);
}

export async function latestRuleReport(db: Database, page: number, rule: AuditRule) {
  const run = await latestRun(db);
  if (!run) return { run: null, items: [] };
  return readReportPage(db, run, page, true, rule);
}

async function readReportPage(db: Database, run: Run, page: number, issuesOnly: boolean, rule?: AuditRule) {
  const id = run.id;
  const queries = orm(db);
  const rows = await queries
    .table(fromExpression(`cms_seo_audit_pages p ${duplicates} left join cms_seo_audit_metadata detail on detail.run_id=p.run_id and detail.ordinal=p.ordinal`))
    .selectRaw(
      `p.ordinal,p.url,p.kind,p.checked_at,p.status_code,p.title,p.issues,d.copies,detail.signals,m.description,m.copies as description_copies,p.parent_ordinal, inbound.sources as incoming,
        case when ${ruleCondition("Review single incoming link")} then 1 else 0 end as single_incoming`,
    )
    .whereRaw(
      `p.run_id=? ${rule ? "and " + ruleCondition(rule) : issuesOnly ? "and " + issueCount + ">0" : ""}`,
    )
    .orderByRaw("p.ordinal")
    .limitRaw("40")
    .offsetRaw("?")
    .statement(id, id, id, id, (page - 1) * 40)
    .all<{
      incoming: number | null;
      single_incoming: number;
      ordinal: number;
      url: string;
      kind: string;
      checked_at: string | null;
      status_code: number | null;
      title: string | null;
      issues: string | null;
      copies: number | null;
      description_copies: number | null;
      description: string | null;
      signals: string | null;
      parent_ordinal: number | null;
    }>();
  return { run: await runSummary(db, run, rule), items: rows.results.map(({ issues, copies, signals, description, description_copies, parent_ordinal, incoming, single_incoming, ...row }) => {
    const findings: Finding[] = JSON.parse(issues ?? "[]");
    if (copies) findings.push({ rule: "Duplicate title", evidence: String(copies) + " × " + row.title });
    if (description_copies) findings.push({ rule: "Duplicate description", evidence: String(description_copies) + " × " + description });
    const measured: Signals | null = signals ? JSON.parse(signals) : null;
    findings.push(...pageMetricFindings(measured));
    if (single_incoming) findings.push({ rule: "Review single incoming link", evidence: incoming + " distinct crawled page with a follow link" });
    return { ...row, findings, signals: measured,
      fromSitemap: row.kind === "page" && parent_ordinal !== null };
  }) };
}
