import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { s } from "@platform/schema/index.ts";
import { isDatabaseConstraintError } from "../../../common/database/error.ts";
import { defineJob } from "../../../common/queue/service.ts";
import type { Queue } from "../../../common/queue/model/contracts.ts";
import { auditSeoRecipe, auditSitemapParts } from "../page/service.ts";
import { cmsConfigFrom, readDomainsRecord, readSiteRecord } from "../site/document.ts";
import type { RobotsCache } from "./robots.ts";
import type { SitemapAlternates } from "./sitemap.ts";
import { inspectTarget, type Target, type Result, type ProbeCache, type InspectionOptions } from "./inspect.ts";

import { countsAsAuditIssue } from "./rules.ts";
import { pageMetricFindings } from "./page-metrics.ts";
import { localPreviewOrigin, previewInspection } from "./preview.ts";

export const auditJob = defineJob({
  key: "cms.seo.audit", revision: 1, delivery: "persistent", defaultQueueKey: "default",
  payloadVersion: 1, maxAttempts: 3, replaySafety: "idempotent",
  payload: s.object({ runId: s.string().uuid(), ordinal: s.integer().min(0), localPreview: s.boolean().optional() }),
});

function auditDomains<T extends { canonicalPolicy: string }>(domains: readonly T[], localPreview: boolean) {
  const independent = domains.filter(domain => domain.canonicalPolicy === "independent");
  return localPreview ? independent.slice(0, 1) : independent;
}

type Planned = Target & { parent: number | null };
export async function auditPlan(db: Database, localPreview = false): Promise<Planned[]> {
  const config = cmsConfigFrom(db);
  const site = await readSiteRecord(config);
  if (site?.value.status !== "active") return [];
  const { value } = await readDomainsRecord(config);
  const targets: Planned[] = [];
  for (const domain of auditDomains(value.items, localPreview)) {
    const origin = localPreview ? new URL("https://" + domain.host).origin : publicOrigin(domain.host);
    if (!origin) continue;
    const index = targets.length;
    targets.push({ kind: "index", url: origin + "/sitemap.xml", alternates: [], parent: null });
    for (const part of await auditSitemapParts(db, domain.host)) {
      const parent = targets.length;
      targets.push({ kind: "sitemap", url: part.url, alternates: [], parent: index });
      for (const page of part.pages) targets.push({ kind: "page", url: page.loc, alternates: page.alternates, parent });
    }
  }
  return targets;
}

export async function entryPageTargets(db: Database, pageId: string, origin?: string, localPreview = false) {
  const { value } = await readDomainsRecord(cmsConfigFrom(db));
  const targets = new Map<string, Target & { locale: string; sitemapUrl: string }>();
  for (const domain of auditDomains(value.items, localPreview)) {
    const publicUrl = localPreview ? new URL("https://" + domain.host).origin : publicOrigin(domain.host);
    if (!publicUrl || (origin && publicUrl !== origin)) continue;
    for (const part of await auditSitemapParts(db, domain.host, pageId)) {
      for (const page of part.pages) {
        const locale = page.alternates.find(link => link.href === page.loc && link.hreflang !== "x-default")?.hreflang;
        targets.set(page.loc, { kind: "page", url: page.loc, alternates: page.alternates,
          locale: locale ?? domain.defaultLocale ?? "", sitemapUrl: part.url });
      }
    }
  }
  return [...targets.values()];
}

async function inspectConfiguredTarget(db: Database, target: Target, children: string[], signal: AbortSignal | undefined, options: InspectionOptions) {
  const recipe = target.kind === "page" ? await auditSeoRecipe(db, new URL(target.url)) : null;
  const template = recipe?.template;
  const jsonLd = template && typeof template === "object" && "jsonLd" in template ? template.jsonLd : recipe ? [] : undefined;
  return inspectTarget(target, children, signal, { ...options, configuredJsonLd: jsonLd, productSnippetCheck: recipe?.productSnippetCheck, home: recipe?.home, sourceLocale: recipe?.sourceLocale });
}

export async function inspectEntryPage(db: Database, pageId: string, url: string, signal?: AbortSignal, localPreview = false) {
  if (!URL.canParse(url)) return null;
  const targets = await entryPageTargets(db, pageId, new URL(url).origin, localPreview);
  const target = targets.find(page => page.url === url);
  if (!target) return null;
  const result = await inspectConfiguredTarget(db, target, [], signal, { ...previewInspection(localPreview), sitemapUrl: target.sitemapUrl });
  return { ...result, issues: [...result.issues, ...pageMetricFindings(result.signals)] };
}

export function publicOrigin(host: string) {
  if (!URL.canParse("https://" + host)) return;
  const url = new URL("https://" + host);
  if (url.hostname !== host || !host.includes(".") || /(?:\.local|\.localhost|\.internal|\.[0-9]+)$/.test(host)) return;
  return url.origin;
}

export async function startAudit(db: Database, queue: Queue, targets: Planned[], localPreview = false) {
  if (!targets.length) throw new Error("No active public domain to audit.");
  const id = crypto.randomUUID();
  const job = await queue.prepare({ job: auditJob, payload: { runId: id, ordinal: 0, ...(localPreview && { localPreview: true }) } });
  const queries = orm(db);
  const statements = [queries.table("cms_seo_audit_runs").whereNull("active_slot").delete().statement(),
    queries
      .table("cms_seo_audit_runs")
      .insert({
        id,
        started_at: new Date().toISOString(),
        state: "running",
        active_slot: 1,
        total: targets.length,
      })
      .statement()];
  for (let i = 0; i < targets.length; i += 15) {
    const batch = targets.slice(i, i+15);
    const queries = orm(db);
    statements.push(queries
      .table("cms_seo_audit_pages")
      .insertValues(
        ["run_id", "ordinal", "parent_ordinal", "url", "kind", "alternates"],
        batch.map(() => "(?,?,?,?,?,?)").join(","),
      )
      .statement(
        ...batch.flatMap((item, j) => [
          id,
          i + j,
          item.parent,
          item.url,
          item.kind,
          JSON.stringify(item.alternates),
        ]),
      ));
  }
  try { await db.batch([...statements, ...job.statements]); }
  catch (error) {
    if (!isDatabaseConstraintError(error, "unique")) throw error;
    const queries = orm(db);
    const active = await queries
      .table("cms_seo_audit_runs")
      .select("id")
      .where("active_slot", 1)
      .first<{ id: string }>();
    if (!active) throw error;
    return active.id;
  }
  await queue.dispatch(job);
  return id;
}

type PageRow = { url: string; kind: Target["kind"]; alternates: string; parent_ordinal: number | null; checked_at: string | null };
async function readPage(db: Database, run: string, ordinal: number) {
  const queries = orm(db);
  return queries
    .table("cms_seo_audit_pages")
    .select("url", "kind", "alternates", "parent_ordinal", "checked_at")
    .where("run_id", run)
    .where("ordinal", ordinal)
    .first<PageRow>();
}

function resultUpdates(db: Database, run: string, ordinal: number, result: Result, recheck = false) {
  const activeRun = "exists (select 1 from cms_seo_audit_runs where id=cms_seo_audit_pages.run_id and state='running')";
  const queries = orm(db);
  const page = queries
    .table("cms_seo_audit_pages")
    .updateRaw("checked_at=?,issues=?,issue_count=?,status_code=?,title=?")
    .whereRaw(`run_id=? and ordinal=?${recheck ? "" : " and " + activeRun}`)
    .statement(
      new Date().toISOString(),
      JSON.stringify(result.issues),
      result.issues.filter(finding => countsAsAuditIssue(finding.rule)).length,
      result.status,
      result.title,
      run,
      ordinal,
    );
  if (recheck) {
    const queries = orm(db);
    return [
      page,
      queries
        .table("cms_seo_audit_metadata")
        .where("run_id", run)
        .where("ordinal", ordinal)
        .delete()
        .statement(),
      queries
        .table("cms_seo_audit_metadata")
        .insertUsing(
          ["run_id", "ordinal", "description", "signals"],
          "select run_id,ordinal,?,? from cms_seo_audit_pages where run_id=? and ordinal=?",
          result.description ?? "",
          JSON.stringify(result.signals ?? null),
          run,
          ordinal,
        )
        .statement(),
    ];
  }
  return [page, queries
    .table("cms_seo_audit_metadata")
    .insertUsing(
      ["run_id", "ordinal", "description", "signals"],
      "select id,?,?,? from cms_seo_audit_runs where id=? and state='running'",
      ordinal,
      result.description ?? "",
      JSON.stringify(result.signals ?? null),
      run,
    )
    .statement()];
}

type DiscoveredTarget = { url: string; kind: "page" | "sitemap" };

async function discoveryAdditions(db: Database, runId: string, candidates: DiscoveredTarget[], result: Result) {
  const additions: DiscoveredTarget[] = [];
  for (let i = 0; i < candidates.length; i += 40) {
    const batch = candidates.slice(i, i + 40);
    const queries = orm(db);
    const known = await queries
      .table("cms_seo_audit_pages")
      .selectRaw("url")
      .whereRaw(`run_id=? and url in (${batch.map(() => "?").join(",")})`)
      .statement(runId, ...batch.map(item => item.url))
      .all<{ url: string }>();
    const seen = new Set(known.results.map(row => row.url));
    additions.push(...batch.filter(item => !seen.has(item.url)));
  }
  if (additions.length) {
    const queries = orm(db);
    const count = await queries
      .table("cms_seo_audit_pages")
      .count("n")
      .where("run_id", runId)
      .where(expr.ne(expr.col("kind"), "index"))
      .whereNull("parent_ordinal")
      .first<{ n: number }>();
    const available = Math.max(0, 5000 - Number(count?.n ?? 0));
    if (additions.length > available) {
      result.issues.push({ rule: "Page discovery limit", evidence: String(additions.length - available) });
      additions.length = available;
    }
  }
  return additions;
}

function discoveredTargets(pages: Set<string>, sitemaps: Set<string>): DiscoveredTarget[] {
  return [
    ...[...sitemaps].map(url => ({ url, kind: "sitemap" as const })),
    ...[...pages].filter(url => !sitemaps.has(url)).map(url => ({ url, kind: "page" as const })),
  ];
}

// Workers may restart or switch runs. Losing this cache only repeats a probe.
let activeProbes: { runId: string; values: ProbeCache; robots: RobotsCache; sitemapLinks: Map<string, SitemapAlternates> } | undefined;

export async function auditStep(db: Database, queue: Queue, runId: string, ordinal: number, signal?: AbortSignal, options: Pick<InspectionOptions, "previewOrigin" | "request"> = {}) {
  const queries = orm(db);
  const run = await queries
    .table("cms_seo_audit_runs")
    .select("state", "total")
    .where("id", runId)
    .first<{ state: string; total: number }>();
  if (run?.state !== "running") return;
  const page = await readPage(db, runId, ordinal);
  if (!page || page.checked_at) return;
  const children = page.kind === "page" ? [] : (await queries
    .table("cms_seo_audit_pages")
    .select("url")
    .where("run_id", runId)
    .where("parent_ordinal", ordinal)
    .getResult<{ url: string }>()).results.map(row => row.url);
  const target: Target = { url: page.url, kind: page.kind, alternates: JSON.parse(page.alternates) };
  const discovered = new Set<string>();
  const discoveredSitemaps = new Set<string>();
  if (activeProbes?.runId !== runId) activeProbes = { runId, values: new Map(), robots: new Map(), sitemapLinks: new Map() };
  const parent = page.parent_ordinal;
  const result = await inspectConfiguredTarget(db, target, children, signal, {
    ...options, outsideSitemap: page.parent_ordinal === null, compareSitemap: page.kind !== "sitemap" || page.parent_ordinal !== null,
    discovered, discoveredSitemaps, probes: activeProbes.values, robots: activeProbes.robots,
    sitemapLinkCache: activeProbes.sitemapLinks,
    sitemapUrl: page.kind === "page" && parent !== null ? async () => (await readPage(db, runId, parent))?.url : undefined,
  });
  signal?.throwIfAborted();
  const active = await queries
    .table("cms_seo_audit_runs")
    .select("id")
    .where("id", runId)
    .where("state", "running")
    .first();
  if (!active) return;
  const additions = await discoveryAdditions(db, runId, discoveredTargets(discovered, discoveredSitemaps), result);
  const statements = resultUpdates(db, runId, ordinal, result);
  for (let i = 0; i < additions.length; i += 15) {
    const batch = additions.slice(i, i + 15);
    const queries = orm(db);
    statements.push(queries
      .table("cms_seo_audit_pages")
      .insertUsing(
        ["run_id", "ordinal", "url", "kind", "alternates"],
        batch
          .map(
            () =>
              "select id,total+?, ?,?,'[]' from cms_seo_audit_runs where id=? and state='running'",
          )
          .join(" union all "),
      )
      .statement(...batch.flatMap(({ url, kind }, j) => [i + j, url, kind, runId])));
  }
  if (additions.length) {
    run.total += additions.length;
    const queries = orm(db);
    statements.push(queries
      .table("cms_seo_audit_runs")
      .where("id", runId)
      .where("state", "running")
      .update({ total: run.total })
      .statement());
  }
  let next;
  if (ordinal + 1 < run.total) {
    const intent = runId + ":" + (ordinal + 1);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(intent)));
    next = await queue.prepare({ job: auditJob, payload: { runId, ordinal: ordinal + 1, ...(options.previewOrigin === localPreviewOrigin && { localPreview: true }) },
      idempotencyKey: intent, intentFingerprint: Array.from(hash, b => b.toString(16).padStart(2, "0")).join("") });
    statements.push(...next.statements);
  } else {
    const queries = orm(db);
    statements.push(queries
      .table("cms_seo_audit_runs")
      .where("id", runId)
      .where("state", "running")
      .update({ state: "complete", active_slot: null, completed_at: new Date().toISOString() })
      .statement());
  }
  try { await db.batch(statements); }
  catch (error) {
    if (isDatabaseConstraintError(error, "unique") && (await readPage(db, runId, ordinal))?.checked_at) return;
    throw error;
  }
  if (next) await queue.dispatch(next);
  else if (activeProbes?.runId === runId) activeProbes = undefined;
}

export async function recheckLatestUrl(db: Database, url: string, signal?: AbortSignal, localPreview = false) {
  const queries = orm(db);
  const page = await queries
    .table("cms_seo_audit_pages")
    .project(expr.col("run_id"), expr.col("ordinal"))
    .where(
      expr.all(
        expr.eq(
          expr.col("run_id"),
          queries
            .table("cms_seo_audit_runs")
            .project(expr.col("id"))
            .orderByExpression(expr.col("started_at"), "desc")
            .limit(1)
            .scalar(),
        ),
        expr.eq(expr.col("url"), url),
        expr.not(expr.isNull(expr.col("checked_at"))),
      ),
    )
    .first<{ run_id: string; ordinal: number }>();
  return page ? recheckPage(db, page.run_id, page.ordinal, signal, localPreview) : false;
}

export async function recheckPage(db: Database, run: string, ordinal: number, signal?: AbortSignal, localPreview = false) {
  const page = await readPage(db, run, ordinal);
  if (!page?.checked_at) return false;
  const current = await auditPlan(db, localPreview);
  const index = current.findIndex(p => p.url === page.url && p.kind === page.kind);
  let target: Target | undefined = current[index];
  if (!target && page.kind !== "index" && page.parent_ordinal === null &&
      current.some(seed => seed.kind === "index" && new URL(seed.url).origin === new URL(page.url).origin))
    target = { url: page.url, kind: page.kind, alternates: [] };
  const discovered = new Set<string>();
  const discoveredSitemaps = new Set<string>();
  const parent = current[index]?.parent;
  const result: Result = target
    ? await inspectConfiguredTarget(db, target, target.kind === "page" ? [] : current.filter(p => p.parent === index).map(p => p.url), signal, {
      ...previewInspection(localPreview), outsideSitemap: index < 0, compareSitemap: index >= 0, discovered, discoveredSitemaps,
      sitemapUrl: target.kind === "page" && parent !== null && parent !== undefined ? current[parent]?.url : undefined,
    })
    : { status: null, title: "", issues: [] };
  await discoveryAdditions(db, run, discoveredTargets(discovered, discoveredSitemaps), result);
  const [updated] = await db.batch(resultUpdates(db, run, ordinal, result, true));
  return updated?.rowsWritten !== 0;
}
