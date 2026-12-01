import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { configTables } from "@service/common/config/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { Queue, PersistentJobPlan } from "@service/common/queue/model/contracts.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { createCmsSeoService } from "@service/features/cms/seo/service.ts";
import { auditPlan, auditStep, entryPageTargets, inspectEntryPage, recheckLatestUrl, recheckPage, startAudit } from "@service/features/cms/seo-audit/work.ts";
import { auditPageUrl, previewInspection, usesLocalPreview } from "@service/features/cms/seo-audit/preview.ts";
import { pageMetricFindings } from "@service/features/cms/seo-audit/page-metrics.ts";
import { auditOverview, recheckTargets, reportPage } from "@service/features/cms/seo-audit/report.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";
import { testDouble } from "./test-double.ts";

test("audit fetches pages and additional same-origin sitemaps discovered in public XML", async t => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => db.close());
  db.execute(renderSqlSchema([...cmsTables, ...configTables]));
  const origin = "https://audit.example";
  await createCmsSiteService(db).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
    domains: [{ host: "audit.example", canonicalPolicy: "independent" }] });
  const plans: { runId: string; ordinal: number }[] = [];
  const queue = testDouble<Queue>({
    prepare: async input => {
      plans.push(input.payload as typeof plans[number]);
      return testDouble<PersistentJobPlan>({ statements: [] });
    },
    dispatch: async () => {},
  });
  const targets = [{ kind: "index" as const, url: origin + "/sitemap.xml", alternates: [], parent: null }];
  const run = await startAudit(db, queue, targets);
  const fetched: string[] = [];
  const request: typeof fetch = async input => {
    const url = new URL(String(input));
    assert.equal(url.origin, origin);
    fetched.push(url.pathname + url.search);
    if (url.pathname === "/robots.txt") return new Response([
      "Sitemap: " + origin + "/robots-map.xml",
      "Sitemap: " + origin + "/robots-map.xml",
      "Sitemap: https://outside.example/robots-map.xml",
      "Sitemap: " + origin + "/_/admin",
      "Sitemap: /relative.xml",
      "Sitemap: " + origin + "/sitemap.xml",
    ].join("\n"));
    if (url.pathname === "/sitemap.xml") {
      return new Response(`<sitemapindex><sitemap><loc>${origin}/extra.xml.gz</loc></sitemap>
        <sitemap><loc>https://outside.example/map.xml</loc></sitemap></sitemapindex>`);
    }
    if (url.pathname === "/extra.xml.gz") {
      return new Response(new Uint8Array(gzipSync(`<urlset><url><loc>${origin}/unlinked?color=blue</loc></url>
        <url><loc>${origin}/unlinked?color=blue</loc></url>
        <url><loc>${origin}/_/admin</loc></url>
        <url><loc>https://outside.example/unlinked</loc></url></urlset>`)), { headers: { "content-type": "application/gzip" } });
    }
    if (url.pathname === "/robots-map.xml") {
      return new Response(`<sitemapindex><sitemap><loc>${origin}/robots-pages.atom</loc></sitemap>
        <sitemap><loc>${origin}/extra.xml.gz</loc></sitemap></sitemapindex>`);
    }
    if (url.pathname === "/robots-pages.atom") {
      return new Response(`<feed xmlns="http://www.w3.org/2005/Atom"><entry><link href="${origin}/only-in-robots-map"/></entry></feed>`);
    }
    if (url.pathname === "/unlinked" || url.pathname === "/only-in-robots-map") return new Response('<script type="application/ld+json">{"@type":"Product","name":"Unlinked product"}</script>',
      { headers: { "content-type": "text/html" } });
    assert.fail("Unexpected request " + url.href);
  };
  while (plans.length) {
    const { runId, ordinal } = plans.shift()!;
    await auditStep(db, queue, runId, ordinal, undefined, { request });
    await auditStep(db, queue, runId, ordinal, undefined, { request });
  }
  assert.deepEqual(fetched, ["/robots.txt", "/sitemap.xml", "/robots-map.xml", "/extra.xml.gz", "/robots-pages.atom", "/unlinked?color=blue", "/only-in-robots-map"]);
  const report = await reportPage(db, run, 1, false);
  assert.equal(report?.run.checked, 6);
  assert.ok(report?.items.find(item => item.url.endsWith("/extra.xml.gz"))?.findings.some(finding => finding.rule === "Duplicate sitemap URL"));
  assert.ok(report?.items.find(item => item.url.endsWith("/unlinked?color=blue"))?.findings.some(finding => finding.rule === "Review Product snippet eligibility"));
  assert.ok(report?.items.find(item => item.url.endsWith("/only-in-robots-map"))?.findings.some(finding => finding.rule === "Review Product snippet eligibility"));
});

test("discovers a direct URL set and reads robots sitemap hints even if the default map is missing", { timeout: 5000 }, async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const origin = "https://audit.example";
  const target = { kind: "index" as const, url: origin + "/sitemap.xml", alternates: [] };
  const discovered = new Set<string>();
  const discoveredSitemaps = new Set<string>();
  const rootStarted = Promise.withResolvers<void>();
  const request = async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/robots.txt")) {
      await rootStarted.promise;
      return new Response("Sitemap: " + origin + "/other.xml");
    }
    rootStarted.resolve();
    return new Response(`<urlset><url><loc>${origin}/product</loc></url></urlset>`);
  };
  const observed = await inspectTarget(target, [origin + "/planned.xml"], undefined, { request, discovered, discoveredSitemaps });
  assert.deepEqual(observed.issues, []);
  assert.deepEqual([...discovered], [origin + "/product"]);
  assert.deepEqual([...discoveredSitemaps], [origin + "/other.xml"]);
  discoveredSitemaps.clear();
  const missing = await inspectTarget(target, [], undefined, {
    discoveredSitemaps,
    request: async input => String(input).endsWith("/robots.txt") ? request(input) : new Response(null, { status: 404 }),
  });
  assert.equal(missing.status, 404);
  assert.deepEqual([...discoveredSitemaps], [origin + "/other.xml"]);
});

test("discoveries use page links in text, RSS and Atom sitemaps", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const origin = "https://audit.example";
  const page = origin + "/feed-page";
  const cases: [string, string, string][] = [
    ["text.txt", "text/plain", `\uFEFF${page}\r\nhttps://outside.example/entry\n${origin}/_/admin\n`],
    ["feed.rss", "application/rss+xml", `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>
      <link>${origin}/feed-home</link><item><link>${page}</link><guid>${origin}/identifier</guid>
      <media:content url="${origin}/video.mp4"/></item></channel></rss>`],
    ["feed.atom", "application/atom+xml", `<feed xmlns="http://www.w3.org/2005/Atom"><link href="${origin}/feed-home"/>
      <entry><link rel="self" href="${origin}/entry-record"/><link href="${page}"/>
      <link rel="enclosure" href="${origin}/video.mp4"/></entry></feed>`],
  ];
  for (const [path, contentType, body] of cases) {
    const discovered = new Set<string>();
    const sitemap = { kind: "sitemap" as const, url: origin + "/" + path, alternates: [] };
    const result = await inspectTarget(sitemap, [], undefined, {
      request: async (_input, init) => new Headers(init?.headers).get("accept")?.split(",").includes(contentType)
        ? new Response(body, { headers: { "content-type": contentType } }) : new Response(null, { status: 406 }),
      discovered, compareSitemap: false,
    });
    assert.deepEqual(result.issues, [], path);
    assert.deepEqual([...discovered], [page], path);
  }
  const discovered = new Set<string>();
  const invalid = await inspectTarget({ kind: "sitemap", url: origin + "/bad.txt", alternates: [] }, [], undefined, {
    compareSitemap: false, discovered,
    request: async () => new Response(`${page}\n/relative\n${page} ${origin}/another\n${page}`),
  });
  assert.deepEqual(invalid.issues.map(finding => finding.rule), ["Invalid sitemap", "Invalid sitemap", "Duplicate sitemap URL"]);
  assert.deepEqual([...discovered], [page]);
});

test("checks image and video sitemap fields without adding media URLs to the page queue", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const origin = "https://audit.example", page = origin + "/watch";
  const target = { kind: "sitemap" as const, url: origin + "/media.xml", alternates: [] };
  const xml = (media: string) => `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
    xmlns:i="http://www.google.com/schemas/sitemap-image/1.1" xmlns:v="http://www.google.com/schemas/sitemap-video/1.1">
    <url><loc>${page}</loc>${media}</url></urlset>`;
  async function scan(media: string) {
    const discovered = new Set<string>();
    const result = await inspectTarget(target, [page], undefined, {
      request: async () => new Response(xml(media)), discovered,
    });
    assert.deepEqual([...discovered], [page]);
    return result.issues;
  }
  const image = '<i:image><i:loc>https://cdn.example/photo.webp</i:loc></i:image>';
  const video = `<v:video><v:thumbnail_loc>https://cdn.example/thumb.webp</v:thumbnail_loc>
    <v:title><![CDATA[Tools & widget]]></v:title><v:description>How to use the widget</v:description>
    <v:player_loc>https://example.org/player</v:player_loc><v:duration>45</v:duration></v:video>`;
  assert.deepEqual(await scan(image + video), []);
  const broken = await scan('<i:image><i:loc>/relative.webp</i:loc></i:image>' + `<v:video>
    <v:title> </v:title><v:description>${"x".repeat(2049)}</v:description><v:content_loc>${page}#video</v:content_loc>
    <v:duration>28801</v:duration></v:video>`);
  assert.deepEqual(broken.map(finding => finding.rule), ["Invalid image sitemap markup", "Invalid video sitemap markup"]);
  for (const field of ["thumbnail_loc", "title", "description", "content_loc", "duration"]) {
    assert.ok(broken[1]?.evidence.includes(field), field);
  }
  const duplicate = await scan(video.replace("<v:duration>45</v:duration>", "<v:title>Second title</v:title>"));
  assert.match(duplicate[0]?.evidence ?? "", /duplicate video:title/);
  const limit = await scan(image.repeat(1001));
  assert.match(limit[0]?.evidence ?? "", /1,000/);
});

test("checks Media RSS video fields and honors inherited metadata", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const origin = "https://audit.example", page = origin + "/watch";
  const target = { kind: "sitemap" as const, url: origin + "/media.rss", alternates: [] };
  const feed = (content: string, channel = "") => `<rss version="2.0" xmlns:m="http://search.yahoo.com/mrss/">
    <channel><link>${origin}/feed</link><item>${content}<link>${page}</link></item>${channel}</channel></rss>`;
  async function scan(body: string) {
    const discovered = new Set<string>();
    const result = await inspectTarget(target, [], undefined, {
      request: async () => new Response(body), compareSitemap: false, discovered,
    });
    assert.deepEqual([...discovered], [page]);
    return result.issues;
  }
  const title = "<m:title>How to use the widget</m:title>";
  const description = "<m:description>Video demonstration</m:description>";
  const thumbnail = '<m:thumbnail url="https://cdn.example/preview.webp"/>';
  const video = '<m:content medium="video" url="https://cdn.example/widget.mp4"/>';
  assert.deepEqual(await scan(feed(title + `<m:group>${description}${video}</m:group>`, thumbnail)), []);
  assert.deepEqual(await scan(feed('<m:content medium="image" url="https://cdn.example/preview.webp"/>')), []);
  assert.deepEqual(await scan(feed(title + description + thumbnail +
    '<m:content medium="video"><m:player url="https://cdn.example/player"/></m:content>')), []);
  const bad = await scan(feed(`<m:content type="video/mp4">
    <m:title>${"x".repeat(101)}</m:title><m:player url="${page}#video"/>
    <m:thumbnail url="/relative.webp"/></m:content>`));
  assert.deepEqual(bad.map(issue => issue.rule), ["Invalid mRSS video markup"]);
  for (const detail of ["medium", "title", "description", "player", "thumbnail"]) {
    assert.ok(bad[0]?.evidence.includes(detail), detail);
  }
  const override = await scan(feed(title + description + thumbnail +
    '<m:content medium="video" url="https://cdn.example/widget.mp4"><m:title/></m:content>'));
  assert.match(override[0]?.evidence ?? "", /missing media:title/);
  const discovered = new Set<string>();
  const missingLink = await inspectTarget(target, [], undefined, {
    request: async () => new Response(feed(title + description + thumbnail + video).replace(`<link>${page}</link>`, "")),
    compareSitemap: false, discovered,
  });
  assert.deepEqual([...discovered], []);
  assert.match(missingLink.issues.find(issue => issue.rule === "Invalid mRSS video markup")?.evidence ?? "", /missing.*item link/);
});

test("audit uses CMS sitemap eligibility, survives redelivery and rechecks a repaired URL in the audit report", async t => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => db.close());
  db.execute(renderSqlSchema([...cmsTables,...configTables]));
  const site = await createCmsSiteService(db).create({ defaultLocale: "en", supportedLocales: ["en","ja"], defaultCurrency: "usd",
    domains: [{ host: "audit.example", canonicalPolicy: "independent" }] });
  const module = await createCmsModuleService(db).create(site.id, { key: "pages", name: "Pages", type: "page", routePrefix: "" });
  await installEntityFixture(db, module.id, { key: module.key });
  const entries = createCmsEntryService(db);
  const visible = await entries.create(module.id, { page: { routeKey: "/widget", templateKey: "page" } });
  const hidden = await entries.create(module.id, { page: { routeKey: "/hidden", templateKey: "page" } });
  await createCmsSeoService(db).savePage(hidden.page!.id, { includeInSitemap: true, noindex: true, content: null });
  const targets = await auditPlan(db);
  assert.deepEqual(targets.map(t => new URL(t.url).pathname), ["/sitemap.xml","/sitemap-pages.xml","/widget","/ja/widget"]);
  const plans: { runId: string; ordinal: number }[] = [];
  const queue = testDouble<Queue>({
    prepare: async input => {
      if (input.idempotencyKey) assert.match(input.intentFingerprint!, /^[a-f0-9]{64}$/);
      plans.push(input.payload as typeof plans[number]);
      return testDouble<PersistentJobPlan>({ statements: [] });
    },
    dispatch: async () => {},
  });
  let fixed = false;
  let sitemapOnlyLanguages = false;
  let extraLink = "";
  const requests = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).origin, "https://audit.example");
    assert.equal(init.redirect, "manual");
    if (url.endsWith("/robots.txt")) return new Response(null, { status: 404 });
    if (url.endsWith("/new-page")) return new Response("OK");
    if (url.endsWith("/gone")) return new Response(null, { status: 404 });
    const item = targets.find(p => p.url === url)!;
    const children = targets.filter(p => p.parent === targets.indexOf(item));
    if (item.kind !== "page") {
      const tag = item.kind === "index" ? "sitemap" : "url";
      const root = item.kind === "index" ? "sitemapindex" : "urlset";
      return new Response("<"+root+' xmlns:xhtml="http://www.w3.org/1999/xhtml">'+children.map(c => "<"+tag+"><loc>"+c.url+"</loc>"+
        (sitemapOnlyLanguages ? c.alternates.map(a => '<xhtml:link rel="alternate" hreflang="'+a.hreflang+'" href="'+a.href+'"/>').join("") : "")+
        "</"+tag+">").join("")+"</"+root+">");
    }
    const bad = !fixed && url.endsWith("/ja/widget");
    const links = sitemapOnlyLanguages ? "" : item.alternates.map(a => '<link rel="alternate" hreflang="'+a.hreflang+'" href="'+a.href+'">').join("");
    return new Response('<html lang="'+(!bad && url.endsWith("/ja/widget") ? "ja" : "en")+'"><title>'+url+'</title><meta name="description" content="'+url.repeat(4)+'"><link rel="canonical" href="'+(bad ? targets[2]!.url : url)+'">'+links+
      (bad ? '<meta name="robots" content="noindex"><a href="/gone">Missing</a><a href="https://external.example/">External</a>' : "") + extraLink + "<h1>Widget</h1>", { headers: { "content-type": "text/html" } });
  });
  const versions = await entryPageTargets(db, visible.page!.id);
  assert.deepEqual(versions.map(({ locale, url }) => [locale, url]), [
    ["en", "https://audit.example/widget"], ["ja", "https://audit.example/ja/widget"],
  ]);
  const results = await Promise.all(versions.map(v => inspectEntryPage(db, visible.page!.id, v.url)));
  assert.deepEqual(results[0]?.issues, []);
  assert.deepEqual(results[1]?.issues.map(f => f.rule).sort(), ["Broken internal link", "Canonical mismatch", "Document language mismatch", "Indexing blocked"]);
  sitemapOnlyLanguages = true;
  fixed = true;
  assert.deepEqual((await inspectEntryPage(db, visible.page!.id, versions[0]!.url))?.issues, []);
  assert.deepEqual((await inspectEntryPage(db, visible.page!.id, versions[1]!.url))?.issues, []);
  sitemapOnlyLanguages = false;
  fixed = false;
  assert.deepEqual(await entryPageTargets(db, hidden.page!.id), []);
  assert.equal(await inspectEntryPage(db, hidden.page!.id, versions[0]!.url), null);
  assert.equal(await inspectEntryPage(db, visible.page!.id, "https://outside.example/widget"), null);
  const catalog = (await auditOverview(db)).checks;
  assert.ok(catalog.every(check => check.count === 0));
  assert.ok(catalog.some(check => check.rule === "Duplicate title" && check.siteOnly));
  assert.ok(catalog.some(check => check.rule === "Missing from sitemap" && check.siteOnly));
  assert.ok(catalog.some(check => check.rule === "Review title length" && !check.siteOnly));
  const moduleSeo = createCmsSeoService(db);
  await moduleSeo.saveModule(module.id, { includeInSitemap: true, content: { title: "Widget", jsonLd: [{ "@graph": [{ "@type": "Product" }, { "@type": "BreadcrumbList" }] }] } });
  for (const version of versions) {
    const result = await inspectEntryPage(db, visible.page!.id, version.url);
    assert.deepEqual(result?.issues.filter(f => f.rule === "Missing configured JSON-LD type"),
      [{ rule: "Missing configured JSON-LD type", evidence: "Product" }]);
  }
  await moduleSeo.saveModule(module.id, { includeInSitemap: true, content: {
    title: "Widget",
    jsonLd: [{ "@type": "BreadcrumbList", itemListElement: [{ name: "Widget", item: versions[0]!.url }] }],
  } });
  const explicitBreadcrumb = await inspectEntryPage(db, visible.page!.id, versions[0]!.url);
  assert.deepEqual(explicitBreadcrumb?.issues.filter(f => f.rule === "Missing configured JSON-LD type"),
    [{ rule: "Missing configured JSON-LD type", evidence: "BreadcrumbList" }]);
  const product = '<script type="application/ld+json">{"@type":"Product","name":"Widget"}</script>';
  extraLink = product;
  fixed = true;
  const snippetRules = async (url: string) => {
    const result = await inspectEntryPage(db, visible.page!.id, url);
    return result!.issues.map(f => f.rule).filter(rule => rule.startsWith("Review Product snippet"));
  };
  assert.deepEqual(await snippetRules(versions[0]!.url), ["Review Product snippet eligibility"]);
  const recipe = { title: "Widget", jsonLd: [{ "@type": "Product", name: "Widget" }] };
  await moduleSeo.saveModule(module.id, { includeInSitemap: false, content: recipe });
  assert.deepEqual(await moduleSeo.saveModule(module.id, { productSnippetCheck: false }), {
    moduleId: module.id, includeInSitemap: false, productSnippetCheck: false, content: recipe,
  });
  await moduleSeo.writeModuleFlag(module.id, true);
  const moduleSettings = (await moduleSeo.listModules()).find(item => item.moduleId === module.id);
  assert.equal(moduleSettings?.productSnippetCheck, false);
  assert.equal(moduleSettings?.includeInSitemap, true);
  assert.deepEqual(moduleSettings?.content, recipe);
  for (const version of versions) {
    assert.deepEqual(await snippetRules(version.url), ["Review Product snippet exemption"]);
  }
  await moduleSeo.saveModule(module.id, { includeInSitemap: true, productSnippetCheck: true, content: null });
  assert.deepEqual(await snippetRules(versions[0]!.url), ["Review Product snippet eligibility"]);
  extraLink = "";
  fixed = false;
  const id = await startAudit(db,queue,targets);
  assert.equal((await auditOverview(db)).current?.score, null);
  assert.equal(await recheckPage(db,id,0), false);
  while (plans.length) {
    const {runId,ordinal} = plans.shift()!;
    await auditStep(db,queue,runId,ordinal);
    await auditStep(db,queue,runId,ordinal);
    if (ordinal === 3) {
      assert.equal((await auditOverview(db)).current?.state, "running");
      assert.equal(await recheckPage(db,id,ordinal), true);
      assert.equal((await reportPage(db,id,1,false))?.run.checked, 4);
    }
  }
  const before = await reportPage(db,id,1,true);
  assert.equal(before?.run.checked,5);
  assert.equal(before?.items.length,2);
  assert.deepEqual(before.items[0]!.findings.map(f=>f.rule).sort(), ["Broken internal link","Canonical mismatch","Document language mismatch","Indexing blocked"]);
  fixed = true;
  requests.mock.resetCalls();
  const japanese = await inspectEntryPage(db, visible.page!.id, "https://audit.example/ja/widget");
  assert.deepEqual(japanese?.issues, []);
  assert.deepEqual(requests.mock.calls.map(call => call.arguments[0]), ["https://audit.example/ja/widget","https://audit.example/robots.txt","https://audit.example/widget"]);
  await db.prepare("delete from cms_seo_audit_metadata where run_id=? and ordinal=3").bind(id).run();
  assert.equal(await recheckLatestUrl(db, targets[3]!.url), true);
  const metadata = await db.prepare("select description from cms_seo_audit_metadata where run_id=? and ordinal=3").bind(id).first();
  assert.deepEqual(metadata, {description: "https://audit.example/ja/widget".repeat(4)});
  assert.equal((await reportPage(db,id,1,true))?.run.affected,1);

  const scoreBeforeExemption = (await auditOverview(db)).current?.score;
  const reportBeforeExemption = await reportPage(db, id, 1, true);
  const recheckBeforeExemption = await recheckTargets(db);
  assert.ok(reportBeforeExemption);
  extraLink = product;
  await moduleSeo.saveModule(module.id, { includeInSitemap: true, productSnippetCheck: false });
  const exemption = "Review Product snippet exemption";
  const eligibility = "Review Product snippet eligibility";
  const snippetCount = async (rule: string) =>
    (await auditOverview(db)).checks.find(check => check.rule === rule)?.count;
  for (const version of versions) assert.ok(await recheckLatestUrl(db, version.url));
  assert.equal(await snippetCount(eligibility), 0);
  assert.equal(await snippetCount(exemption), 2);
  assert.equal((await reportPage(db, id, 1, true, exemption))?.items.length, 2);
  assert.equal((await auditOverview(db)).current?.score, scoreBeforeExemption);
  const reportAfterExemption = await reportPage(db, id, 1, true);
  assert.equal(reportAfterExemption?.run.affected, reportBeforeExemption.run.affected);
  assert.equal(reportAfterExemption?.run.findings, reportBeforeExemption.run.findings);
  assert.deepEqual(await recheckTargets(db), recheckBeforeExemption);
  assert.equal((await recheckTargets(db, exemption))?.ordinals.length, 2);

  await moduleSeo.saveModule(module.id, { includeInSitemap: true, productSnippetCheck: true });
  for (const version of versions) assert.ok(await recheckLatestUrl(db, version.url));
  assert.equal(await snippetCount(eligibility), 2);
  assert.equal(await snippetCount(exemption), 0);
  const failedSnippetOverview = await auditOverview(db);
  assert.equal(failedSnippetOverview.checks.find(check => check.rule === eligibility)?.review, false);
  assert.ok(failedSnippetOverview.current!.score! < scoreBeforeExemption!);

  const recommendations = "Review Product snippet recommendations";
  extraLink = '<script type="application/ld+json">{"@type":"Product","name":"Widget","offers":{"@type":"Offer","price":9}}</script>';
  for (const version of versions) assert.ok(await recheckLatestUrl(db, version.url));
  const recommendedOverview = await auditOverview(db);
  assert.equal(recommendedOverview.checks.find(check => check.rule === recommendations)?.review, true);
  assert.equal(await snippetCount(recommendations), 2);
  assert.equal(await snippetCount(eligibility), 0);
  assert.equal(recommendedOverview.current?.score, scoreBeforeExemption);
  assert.equal((await reportPage(db, id, 1, true))?.run.findings, reportBeforeExemption.run.findings);
  assert.equal((await reportPage(db, id, 1, true, recommendations))?.items.length, 2);
  assert.deepEqual(await recheckTargets(db), recheckBeforeExemption);
  assert.equal((await recheckTargets(db, recommendations))?.ordinals.length, 2);

  await db.prepare(`with recursive n(i) as (select 1 union all select i+1 from n where i<4999)
    insert into cms_seo_audit_pages (run_id,ordinal,url,kind,alternates)
    select ?,4+i,'https://audit.example/discovered/'||i,'page','[]' from n`).bind(id).run();
  await db.prepare("update cms_seo_audit_runs set total=5004 where id=?").bind(id).run();
  extraLink = '<a href="/new-page">New</a>';
  assert.ok(await recheckPage(db,id,3));
  assert.equal((await reportPage(db,id,1,true,"Page discovery limit"))?.items.length, 1);
  assert.equal(await db.prepare("select ordinal from cms_seo_audit_pages where run_id=? and url=?")
    .bind(id,"https://audit.example/new-page").first(), null);
  extraLink = "";
  assert.ok(await recheckPage(db,id,3));
  assert.equal((await reportPage(db,id,1,true,"Page discovery limit"))?.items.length, 0);
  await createCmsSeoService(db).saveLocale(visible.page!.id, { locale: "en", noindex: true });
  assert.deepEqual((await entryPageTargets(db, visible.page!.id)).map(v => v.locale), ["ja"]);
  await createCmsSeoService(db).savePage(visible.page!.id, { includeInSitemap: false, noindex: true, content: null });
  await recheckPage(db,id,3);
  assert.equal((await reportPage(db,id,1,false))?.items[3]?.status_code,null);
  assert.equal((await auditOverview(db)).current?.scanned, 2);
  const second = await startAudit(db,queue,targets);
  assert.equal((await auditOverview(db)).current?.id,second);
  assert.equal(await reportPage(db,id,1,false),null);
  assert.equal(await recheckLatestUrl(db, targets[3]!.url), false);
  assert.equal(await startAudit(db,queue,targets),second);

  const { auditSeoRecipe } = await import("@service/features/cms/page/service.ts");
  const other = await createCmsModuleService(db).create(site.id, { key: "other", name: "Other", type: "page", routePrefix: "" });
  await installEntityFixture(db, other.id, { key: other.key });
  await entries.create(other.id, { page: { routeKey: "/other-widget", templateKey: "page" } });
  await moduleSeo.saveModule(module.id, { productSnippetCheck: false });
  assert.equal((await auditSeoRecipe(db, new URL(versions[0]!.url)))?.productSnippetCheck, false);
  const otherRecipe = await auditSeoRecipe(db, new URL("https://audit.example/other-widget"));
  assert.ok(otherRecipe);
  assert.equal(otherRecipe.productSnippetCheck, undefined);
});

test("single-page inspection lists each published language domain", async t => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => db.close());
  db.execute(renderSqlSchema([...cmsTables, ...configTables]));
  const site = await createCmsSiteService(db).create({
    defaultLocale: "en", supportedLocales: ["en", "ja"], defaultCurrency: "usd", localeRouting: "host",
    domains: [
      { host: "en.example", canonicalPolicy: "independent", defaultLocale: "en" },
      { host: "ja.example", canonicalPolicy: "independent", defaultLocale: "ja" },
    ],
  });
  const module = await createCmsModuleService(db).create(site.id, { key: "pages", name: "Pages", type: "page", routePrefix: "" });
  await installEntityFixture(db, module.id, { key: module.key });
  const entry = await createCmsEntryService(db).create(module.id, { page: { routeKey: "/widget", templateKey: "page" } });
  const versions = await entryPageTargets(db, entry.page!.id);
  assert.deepEqual(versions.map(v => [v.locale, v.url]).sort(), [
    ["en", "https://en.example/widget"], ["ja", "https://ja.example/widget"],
  ]);
  const app = (mode: "development" | "production", ops: boolean) => ({
    platform: { mode, deployment: "standalone" as const, environment: {}, appName: "audit" },
    configuration: { ops, allowedOrigins: [] },
  });
  assert.equal(usesLocalPreview(app("development", true)), false);
  assert.equal(usesLocalPreview(app("production", false)), false);
  const local = usesLocalPreview(app("development", false));
  assert.equal(local, true);
  const targets = await auditPlan(db, local);
  assert.ok(targets.every(target => new URL(target.url).hostname === "en.example"));
  assert.deepEqual((await entryPageTargets(db, entry.page!.id, undefined, local)).map(v => v.locale), ["en"]);
  const jobs: { runId: string; ordinal: number; localPreview?: boolean }[] = [];
  const queue = testDouble<Queue>({
    prepare: async input => {
      jobs.push(input.payload as typeof jobs[number]);
      return testDouble<PersistentJobPlan>({ statements: [] });
    },
    dispatch: async () => {},
  });
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    calls.push(url.href);
    assert.equal(url.origin, "http://localhost:3000");
    if (url.pathname.endsWith(".xml")) {
      const index = url.pathname === "/sitemap.xml";
      return new Response(index
        ? "<sitemapindex><sitemap><loc>http://localhost:3000/sitemap-pages.xml</loc></sitemap></sitemapindex>"
        : "<urlset><url><loc>https://en.example/widget</loc></url></urlset>");
    }
    if (url.pathname === "/robots.txt") return new Response(null, {status: 404});
    return new Response('<html lang="en"><title>Widget</title><link rel="canonical" href="http://localhost:3000/widget"><h1>Widget</h1>', {headers: {"content-type":"text/html"}});
  });
  await startAudit(db, queue, targets, local);
  while (jobs.length) {
    const job = jobs.shift()!;
    assert.equal(job.localPreview, true);
    await auditStep(db, queue, job.runId, job.ordinal, undefined, previewInspection(job.localPreview));
  }
  assert.ok(calls.includes("http://localhost:3000/robots.txt"));
  assert.equal((await auditOverview(db)).checks.find(check => check.rule === "Missing from sitemap")?.count, 0);
  calls.length = 0;
  assert.equal(await recheckLatestUrl(db, versions[0]!.url, undefined, local), true);
  assert.ok(calls.includes("http://localhost:3000/widget"));
  calls.length = 0;
  const result = await inspectEntryPage(db, entry.page!.id, versions[0]!.url, undefined, local);
  assert.equal(result?.status, 200);
  assert.ok(!result.issues.some(issue => issue.rule === "Canonical mismatch"));
  const scopedLength = result.issues.find(issue => issue.rule === "Review title length");
  const siteLength = (await reportPage(db, (await auditOverview(db)).current!.id, 1, true, "Review title length"))
    ?.items[0]?.findings.find(issue => issue.rule === "Review title length");
  assert.ok(scopedLength);
  assert.deepEqual(scopedLength, siteLength);
  assert.ok(calls.includes("http://localhost:3000/widget"));

});

test("page metric findings use inclusive editorial ranges and require indexability", () => {
  const signals = { titleLength: 15, descriptionLength: 160, responseMs: 1000, schemaTypes: [], followLinks: [], indexable: true };
  assert.deepEqual(pageMetricFindings(signals), []);
  assert.deepEqual(pageMetricFindings({ ...signals, titleLength: 70, descriptionLength: 100 }), []);
  assert.deepEqual(pageMetricFindings({ ...signals, titleLength: 0, descriptionLength: 0 }), []);
  const outside = { ...signals, titleLength: 71, descriptionLength: 99, responseMs: 1001 };
  assert.deepEqual(pageMetricFindings(outside).map(({ rule }) => rule), [
    "Review title length", "Review description length", "Review HTML response time",
  ]);
  assert.deepEqual(pageMetricFindings({ ...outside, indexable: false }), []);
});

test("audit probes links after the navigation, discovers pagination and verifies reciprocal hreflang", async t => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const origin = "https://audit.example";
  const discovered = new Set<string>();
  const reply = (lang: string, path: string) => '<link rel="alternate" hreflang="'+lang+'" href="'+origin+path+'">';
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/missing") return new Response(null, { status: 404 });
    if (path === "/jp") return new Response(null, { status: 302, headers: { location: "/new" } });
    if (path === "/de") return new Response(reply("de","/de"));
    if (path !== "/list") return new Response("OK");
    return new Response('<html lang="en"><title>A</title><link rel="canonical" href="/list"><meta name="description" content="A">' +
      reply("en","/list") + reply("ja","/jp") + reply("de","/de") +
      '<template><h1>Hidden</h1></template><h1> </h1>' +
      Array.from({ length: 24 }, (_, i) => '<a href="/item/'+i+'">item</a>').join("") +
      '<a href="/missing">Broken</a><a href="?page=2">Next</a><a href="/_/admin">Admin</a>', { headers: { 'content-type': 'text/html' } });
  });
  const result = await inspectTarget({ kind: "page", url: origin+"/list", alternates: [] }, [], undefined, { discovered });
  assert.deepEqual(result.issues.map(f => f.rule).sort(), [
    "Broken internal link", "Hreflang target not 200", "Missing hreflang return link", "Missing or empty H1",
  ]);
  assert.ok(result.issues.some(f => f.evidence.includes("302") && f.evidence.includes("/jp")));
  assert.ok(discovered.has(origin+"/list?page=2"));
  assert.ok(!discovered.has(origin+"/_/admin"));
});

test("reports duplicate descriptions and clears them after rechecking changed metadata", async t => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => db.close());
  db.execute(renderSqlSchema([...cmsTables, ...configTables]));
  const targets = ["/a", "/b"].map(path => ({ url: "https://audit.example"+path, kind: "page" as const, alternates: [], parent: null }));
  const queue = testDouble<Queue>({ prepare: async () => testDouble<PersistentJobPlan>({ statements: [] }), dispatch: async () => {} });
  t.mock.method(globalThis, "fetch", async (url: string) => url.endsWith("/robots.txt") ? new Response(null, { status: 404 }) : new Response('<html lang="en"><title>'+url+'</title><meta name="description" content="'+"Same".repeat(30)+'"><link rel="canonical" href="'+url+'"><h1>Page</h1><script type="application/ld+json">{"@graph":[{"@type":"Article"}]}</script>', { headers: { 'content-type': 'text/html' } }));
  const run = await startAudit(db, queue, targets);
  await Promise.all([auditStep(db,queue,run,0), auditStep(db,queue,run,0)]);
  await auditStep(db,queue,run,1);
  const before = await reportPage(db,run,1,true);
  assert.equal(before?.run.affected,2);
  const overview = await auditOverview(db);
  assert.equal(overview.current?.score, 0);
  assert.equal(overview.checks.find(check => check.rule === "Duplicate description")?.count, 2);
  assert.equal((await reportPage(db,run,1,true,"Duplicate description"))?.items.length, 2);
  assert.equal((await reportPage(db,run,1,true,"Missing title"))?.items.length, 0);
  for (const row of before!.items) {
    assert.deepEqual(row.findings.map(f => f.rule), ["Review Article markup", "Duplicate description"]);
    assert.deepEqual(row.signals?.schemaTypes, ["Article"]);
  }
  const repeated = JSON.stringify(["/first", "/second"].map(evidence => ({rule: "Broken internal link", evidence})));
  await db.prepare("update cms_seo_audit_pages set issues=?,issue_count=2 where run_id=? and ordinal=0").bind(repeated,run).run();
  assert.equal((await auditOverview(db)).checks.find(check => check.rule === "Broken internal link")?.count, 1);
  const links = await reportPage(db,run,1,true,"Broken internal link");
  assert.equal(links?.items.length, 1);
  assert.equal(links.items[0]?.findings.filter(finding => finding.rule === "Broken internal link").length, 2);
  // Simulate a page leaving the CMS scope.
  await recheckPage(db,run,0);
  assert.equal((await reportPage(db,run,1,true))?.run.affected,0);
});

test("checks the returned content type, HTTP status, document language and missing alt attributes", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const target = { kind: "page" as const, url: "https://audit.example/check", alternates: [] };
  const inspect = (response: Response) => inspectTarget(target, [], undefined, {
    request: async url => String(url).endsWith("/robots.txt") ? new Response(null, { status: 404 })
      : String(url).endsWith("/next") ? new Response(null, { status: 200 }) : response,
  });
  assert.deepEqual((await inspect(new Response(null, { status: 304 }))).issues, [{ rule: "HTTP error", evidence: "304" }]);
  assert.deepEqual((await inspect(new Response(null, { status: 302, headers: { location: "/next" } }))).issues,
    [{ rule: "Unexpected redirect", evidence: "302 → /next" }]);
  for (const type of ["application/json", "text/plain"]) {
    const result = await inspect(new Response("OK", { headers: { "content-type": type } }));
    assert.deepEqual(result.issues, [{ rule: "Unexpected page content type", evidence: type }]);
  }
  const html = '<title>Page</title><meta name="description" content="Example"><link rel="canonical" href="/check"><h1>Page</h1><img src="/one"><img src="/two"><img src="/decorative" alt="">';
  const result = await inspect(new Response(html, { status: 206, headers: { "content-type": "Text/HTML; charset=utf-8" } }));
  assert.deepEqual(result.issues, [
    { rule: "Unexpected page status", evidence: "206" },
    { rule: "Missing document language", evidence: "" },
    { rule: "Missing image alt attribute", evidence: "/one" },
    { rule: "Missing image alt attribute", evidence: "/two" },
  ]);
});

test("redirect diagnostics distinguish loops, broken endpoints and out-of-scope targets", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const origin = "https://audit.example";
  const target = { kind: "page" as const, url: origin + "/start", alternates: [] };
  const redirect = (location?: string) => new Response(null, { status: 301, headers: location ? { location } : undefined });
  async function scan(reply: (path: string) => Response, previewOrigin?: string) {
    const visited: string[] = [];
    const result = await inspectTarget(target, [], undefined, {
      previewOrigin,
      request: async (input, init) => {
        const url = new URL(String(input));
        assert.equal(url.origin, origin);
        assert.equal(init?.redirect, "manual");
        visited.push(url.pathname);
        return reply(url.pathname);
      },
    });
    return { result, visited };
  }
  const loop = await scan(path => redirect(path === "/start" ? "/more" : "/start#fragment"));
  assert.deepEqual(loop.visited, ["/start", "/more"]);
  assert.match(loop.result.issues.find(i => i.rule === "Redirect error")?.evidence ?? "", /loop/i);
  const broken = await scan(path => path === "/start" ? redirect("/gone") : new Response(null, { status: 404 }));
  assert.deepEqual(broken.visited, ["/start", "/gone"]);
  assert.match(broken.result.issues.find(i => i.rule === "Redirect destination error")?.evidence ?? "", /404.*gone/);
  for (const location of [undefined, "https://", "javascript:alert(0)", "https://user@audit.example/end"]) {
    const malformed = await scan(() => redirect(location));
    assert.deepEqual(malformed.visited, ["/start"]);
    assert.ok(malformed.result.issues.some(i => i.rule === "Redirect error"), location);
  }
  for (const location of ["https://outside.example/page", "/_/admin", "/%5F/admin"]) {
    const other = await scan(() => redirect(location));
    assert.deepEqual(other.visited, ["/start"]);
    assert.deepEqual(other.result.issues.map(i => i.rule), ["Unexpected redirect"]);
  }
  const chain = await scan(path => redirect(path === "/start" ? "/1" : "/" + (Number(path.slice(1)) + 1)));
  assert.equal(chain.visited.length, 11);
  assert.match(chain.result.issues.find(i => i.rule === "Redirect error")?.evidence ?? "", /10 hops/);
  const atLimit = await scan(path => path === "/10" ? new Response(null, { status: 200 })
    : redirect(path === "/start" ? "/1" : "/" + (Number(path.slice(1)) + 1)));
  assert.equal(atLimit.visited.length, 11);
  assert.deepEqual(atLimit.result.issues.map(i => i.rule), ["Unexpected redirect"]);
  const preview = await scan(path => path === "/start" ? redirect("http://localhost:3000/end")
    : new Response(null, { status: 200 }), "http://localhost:3000");
  assert.deepEqual(preview.visited, ["/start", "/end"]);
  const failed = await scan(path => {
    if (path === "/start") return redirect("/timed-out");
    throw new Error("Unavailable");
  });
  assert.match(failed.result.issues.find(i => i.rule === "Cannot verify redirect destination")?.evidence ?? "", /timed-out.*Unavailable/);
});

test("robots checks cache successful policies, honor agent exceptions and retry failed requests", async () => {
  const { inspectRobots } = await import("@service/features/cms/seo-audit/robots.ts");
  const page = "https://audit.example/products/item";
  const cache = new Map();
  let requests = 0;
  const request = async () => ++requests === 1 ? new Response(null, { status: 503 }) :
    new Response("User-agent: *\nDisallow: /products/\nAllow: /products/public/\nUser-agent: Bingbot\nAllow: /");
  const inspect = (url: string) => inspectRobots(url, request, new AbortController().signal, cache);
  assert.equal((await inspect(page))[0]?.rule, "Cannot verify robots.txt");
  assert.deepEqual(await inspect(page), [{rule: "Blocked by robots.txt", evidence: "Googlebot · https://audit.example/robots.txt:2"}]);
  assert.deepEqual(await inspect("https://audit.example/products/public/item"), []);
  assert.equal(requests, 2);
});

test("cancelling during HTTP inspection freezes the report and queues no more pages", async t => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => db.close());
  db.execute(renderSqlSchema([...cmsTables, ...configTables]));
  const jobs: number[] = [];
  const queue = testDouble<Queue>({
    prepare: async input => {
      jobs.push((input.payload as { ordinal: number }).ordinal);
      return testDouble<PersistentJobPlan>({ statements: [] });
    }, dispatch: async () => {},
  });
  const target = { url: "https://audit.example/a", kind: "page" as const, alternates: [], parent: null };
  const run = await startAudit(db, queue, [target, { ...target, url: "https://audit.example/b" }]);
  await auditStep(db, queue, run, 0, undefined, { request: async () => {
    await db.prepare("update cms_seo_audit_runs set state='cancelled',active_slot=null where id=?").bind(run).run();
    return new Response(null, { status: 404 });
  } });
  assert.equal((await auditOverview(db)).current?.scanned, 0);
  assert.deepEqual(jobs, [0]);
});

test("duplicate sitemap entries and robots.txt HTML fallback are visible findings", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const { inspectRobots } = await import("@service/features/cms/seo-audit/robots.ts");
  const origin = "https://audit.example";
  const loc = "<url><loc>" + origin + "/page</loc></url>";
  const target = { kind: "sitemap" as const, url: origin + "/sitemap-pages.xml", alternates: [] };
  const result = await inspectTarget(target, [origin + "/page"], undefined, {
    request: async () => new Response("<urlset>" + loc + loc + "</urlset>"),
  });
  assert.deepEqual(result.issues, [{rule: "Duplicate sitemap URL", evidence: origin + "/page"}]);
  for (const entry of ["<url/>", "<url><loc/></url>", "<url><loc>/page</loc></url>", "<url><loc>https://audit.example/page</loc><loc>https://audit.example/other</loc></url>"]) {
    const malformed = await inspectTarget(target, [], undefined, { request: async () => new Response("<urlset>" + entry + "</urlset>") });
    assert.ok(malformed.issues.some(item => item.rule === "Invalid sitemap"), entry);
  }
  const findings = await inspectRobots(origin + "/page", async () => new Response("<!doctype html><title>Home</title>"), new AbortController().signal);
  assert.equal(findings[0]?.rule, "Cannot verify robots.txt");
});

test("hreflang probes other language domains but only expands the crawl within the page origin", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const source = "https://en.example/article";
  const translated = "https://ja.example/article";
  const links = '<link rel="alternate" hreflang="en" href="' + source +
    '"><link rel="alternate" hreflang="ja" href="' + translated + '">';
  const targets = new Set<string>();
  const requested: string[] = [];
  const result = await inspectTarget({ kind: "page", url: source, alternates: [
    { hreflang: "en", href: source }, { hreflang: "ja", href: translated },
  ] }, [], undefined, { discovered: targets, request: async input => {
    const url = String(input);
    requested.push(url);
    if (url.endsWith("/robots.txt")) return new Response(null, { status: 404 });
    return new Response('<html lang="en"><title>Page</title><meta name="description" content="Description">' +
      '<link rel="canonical" href="' + url + '">' + links + '<h1>Page</h1><a href="/next">Next</a>',
    { headers: { "content-type": "text/html" } });
  } });
  assert.deepEqual(result.issues, []);
  assert.ok(requested.includes(translated));
  assert.deepEqual([...targets], ["https://en.example/next"]);
});

test("audits HTTP canonical and reciprocal hreflang without confusing Link header delimiters", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const origin = "https://audit.example";
  const en = origin + "/en";
  const ja = origin + "/ja?mode=a,b";
  const alternates = [{ hreflang: "en", href: en }, { hreflang: "ja", href: ja }];
  const languages = `</en>; rel=alternate; hreflang=en; title="English, current", </ja?mode=a,b>; REL="alternate"; hreflang="JA"`;
  const ignored = `</elsewhere>; rel=canonical; anchor="/different", </other>; rel=canonical; media="print"`;
  async function scan(headers: string, extra = "", returnLink = `<${en}>; rel=alternate; hreflang=en`) {
    const result = await inspectTarget({ kind: "page", url: en, alternates }, [], undefined, {
      request: async input => {
        if (String(input).endsWith("/robots.txt")) return new Response(null, { status: 404 });
        if (String(input) === ja) return new Response("<title>Japanese product</title>", { headers: { Link: returnLink } });
        assert.equal(String(input), en);
        return new Response(`<html lang="en"><head><base href="${origin}/wrong/"><title>English product</title>${extra}</head><body><h1>Watch</h1></body></html>`,
          { headers: { "content-type": "text/html", Link: headers } });
      },
    });
    return { relevant: result.issues.filter(i => /canonical|hreflang|Language link/i.test(i.rule)), indexable: result.signals?.indexable };
  }
  assert.deepEqual(await scan(`<en>; rel=canonical, ${languages}, ${ignored}`), { relevant: [], indexable: true });
  assert.deepEqual(await scan(`<${en}>; rel=canonical, ${languages}`,
    `<link rel="canonical" href="${en}"><link rel="alternate" hreflang="ja" href="${ja}">`), { relevant: [], indexable: true });
  const conflict = await scan(`</old>; rel=canonical, ${languages}`, `<link rel="canonical" href="${en}">`);
  assert.equal(conflict.indexable, false);
  assert.deepEqual(conflict.relevant.map(finding => finding.rule), ["Canonical mismatch"]);
  assert.deepEqual((await scan(`</en>; rel=canonical, ${languages}`, "", `<${ja}>; rel=alternate; hreflang=ja`)).relevant,
    [{ rule: "Missing hreflang return link", evidence: ja }]);
});

test("checks a same-origin canonical target for HTTP errors and Google noindex", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const origin = "https://audit.example", source = origin + "/duplicate", target = origin + "/preferred";
  async function scan(reply: () => Response, canonical = target) {
    const visited: string[] = [];
    const result = await inspectTarget({ kind: "page", url: source, alternates: [] }, [], undefined, {
      request: async input => {
        const url = String(input);
        if (url.endsWith("/robots.txt")) return new Response(null, { status: 404 });
        visited.push(url);
        if (url === source) return new Response(`<html lang="en"><title>Duplicate</title>
          <link rel="canonical" href="${canonical}"><h1>Watch</h1>`, { headers: { "content-type": "text/html" } });
        assert.equal(url, target);
        return reply();
      },
    });
    return { visited, relevant: result.issues.filter(issue => /canonical/i.test(issue.rule)) };
  }
  const broken = await scan(() => new Response(null, { status: 404 }));
  assert.deepEqual(broken.visited, [source, target]);
  assert.match(broken.relevant.find(issue => issue.rule === "Canonical target not 200")?.evidence ?? "", /404.*preferred/);
  const redirected = await scan(() => new Response(null, { status: 301, headers: { location: "/next" } }));
  assert.match(redirected.relevant.find(issue => issue.rule === "Canonical target not 200")?.evidence ?? "", /301.*next/);
  const blocked = await scan(() => new Response('<meta name="googlebot" content="noindex">', { headers: { "content-type": "text/html" } }));
  assert.match(blocked.relevant.find(issue => issue.rule === "Canonical target blocks Google indexing")?.evidence ?? "", /preferred.*noindex/);
  const blockedPdf = await scan(() => new Response("%PDF-1.0", {
    headers: { "content-type": "application/pdf", "X-Robots-Tag": "googlebot: noindex" },
  }));
  assert.ok(blockedPdf.relevant.some(issue => issue.rule === "Canonical target blocks Google indexing"));
  const bingOnly = await scan(() => new Response(null, { headers: { "X-Robots-Tag": "bingbot: noindex" } }));
  assert.deepEqual(bingOnly.relevant.map(issue => issue.rule), ["Canonical mismatch"]);
  const unverified = await scan(() => { throw new Error("Unavailable"); });
  assert.match(unverified.relevant.find(issue => issue.rule === "Cannot verify canonical target")?.evidence ?? "", /preferred.*Unavailable/);
  for (const external of ["https://outside.example/preferred", origin + "/_/admin", origin + "/%5F/admin"]) {
    assert.deepEqual((await scan(() => assert.fail("Target must stay in scope"), external)).visited, [source]);
  }
});

test("checks localized XML sitemap links and accepts them for a sitemap-only page", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const origin = "https://audit.example";
  const url = origin + "/en";
  const ja = origin + "/ja";
  const sitemapUrl = origin + "/map.xml";
  const alternates = [{ hreflang: "en", href: url }, { hreflang: "ja", href: ja }];
  const links = alternates.map(link => `<language:link rel="alternate" hreflang="${link.hreflang}" href="${link.href}"/>`).join("");
  const map = (english: string, japanese: string) => `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
    xmlns:language="http://www.w3.org/1999/xhtml"><url><loc>${url}</loc>${english}</url><url><loc>${ja}</loc>${japanese}</url></urlset>`;
  let sitemapXml = map(links, links);
  let mapStatus = 200, mapReads = 0;
  const request: typeof fetch = async input => {
    const path = String(input);
    if (path.endsWith("/robots.txt")) return new Response(null, { status: 404 });
    if (path === sitemapUrl) {
      mapReads++;
      return new Response(sitemapXml, { status: mapStatus });
    }
    assert.equal(path, url);
    return new Response('<html lang="en"><title>Page</title><link rel="canonical" href="/en"><h1>Page</h1>',
      { headers: { "content-type": "text/html" } });
  };
  const page = { kind: "page" as const, url, alternates };
  const mapTarget = { kind: "sitemap" as const, url: sitemapUrl, alternates: [] };
  const languageRules = (result: Awaited<ReturnType<typeof inspectTarget>>) => result.issues
    .filter(issue => /hreflang|Language link mismatch/i.test(issue.rule));
  const htmlOnly = await inspectTarget(page, [], undefined, { request });
  assert.equal(languageRules(htmlOnly).length, 2);
  const sitemapLinkCache = new Map();
  const sitemapOnly = await inspectTarget(page, [], undefined, { request, sitemapUrl, sitemapLinkCache });
  assert.deepEqual(languageRules(sitemapOnly), []);
  assert.equal(mapReads, 1);
  assert.deepEqual(languageRules(await inspectTarget(page, [], undefined, { request, sitemapUrl, sitemapLinkCache })), []);
  assert.equal(mapReads, 1);

  sitemapXml = map(links + `<language:link rel="alternate" hreflang="ja" href="${ja}"/>
    <language:link rel="alternate" hreflang="fr" href="/fr"/>`, "");
  const observed = languageRules(await inspectTarget(mapTarget, [url, ja], undefined, { request }));
  assert.ok(observed.some(issue => issue.rule === "Invalid sitemap hreflang" && issue.evidence.includes("duplicate hreflang")));
  assert.ok(observed.some(issue => issue.evidence.includes("missing sitemap return link")));
  assert.ok(observed.some(issue => issue.evidence.includes("/fr")));
  mapStatus = 503;
  const unavailable = await inspectTarget(page, [], undefined, { request, sitemapUrl });
  assert.deepEqual(languageRules(unavailable).map(issue => issue.rule), ["Cannot verify sitemap hreflang"]);
});

test("link checks keep four requests busy when one response is slow", { timeout: 5000 }, async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const url = "https://audit.example/page";
  let releaseSlow!: () => void;
  const slow = new Promise<void>(resolve => { releaseSlow = resolve; });
  let started = 0;
  let active = 0;
  let peak = 0;
  const result = await inspectTarget({ kind: "page", url, alternates: [] }, [], undefined, {
    request: async input => {
      const path = new URL(String(input)).pathname;
      if (path === "/robots.txt") return new Response(null, { status: 404 });
      if (path === "/page") return new Response(`<html lang="en"><head><title>Page</title></head><body><h1>Page</h1>${Array.from({ length: 74 }, (_, i) => `<a href="/link-${i}">Link</a>`).join("")}</body></html>`, { headers: { "content-type": "text/html" } });
      started++;
      peak = Math.max(peak, ++active);
      if (path === "/link-0") await slow;
      else await new Promise<void>(resolve => setImmediate(resolve));
      if (started === 74) releaseSlow();
      active--;
      return new Response(null, { status: 200 });
    },
  });
  assert.equal(started, 74);
  assert.equal(peak, 4);
  assert.ok(!result.issues.some(item => item.rule === "Link check limit" || item.rule === "Link request failed"));
});

test("link checks report in-flight and unstarted URLs when their budget expires", async t => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const deadline = new AbortController();
  const originalTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 40000 ? deadline.signal : originalTimeout(ms));
  const origin = "https://audit.example";
  const url = origin + "/page";
  const started: string[] = [];
  const result = await inspectTarget({ kind: "page", url, alternates: [] }, [], undefined, {
    request: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === "/robots.txt") return new Response(null, { status: 404 });
      if (path === "/page") {
        const links = ["/failed", "/pending-1", "/pending-2", "/pending-3", "/pending-4", "/unstarted"];
        return new Response(`<html lang="en"><title>Page</title><h1>Page</h1>${links.map(link => `<a href="${link}">Link</a>`).join("")}</html>`, {
          headers: { "content-type": "text/html" },
        });
      }
      started.push(path);
      if (path === "/failed") throw new Error("network failure");
      if (path === "/pending-4") deadline.abort();
      const signal = init!.signal!;
      signal.throwIfAborted();
      return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    },
  });
  assert.deepEqual(started, ["/failed", "/pending-1", "/pending-2", "/pending-3", "/pending-4"]);
  assert.deepEqual(result.issues.filter(item => item.rule === "Link request failed" || item.rule === "Link check limit"), [
    { rule: "Link request failed", evidence: origin + "/failed" },
    { rule: "Link check limit", evidence: [
      "1 / 6", "Timed out (4)", ...[1, 2, 3, 4].map(number => origin + "/pending-" + number),
      "Not started (1)", origin + "/unstarted",
    ].join("\n") },
  ]);
});

test("a target timeout releases its slot and the page deadline does not stop link checks", async t => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const pageDeadline = new AbortController();
  const targetDeadline = new AbortController();
  const originalTimeout = AbortSignal.timeout;
  let targetCount = 0;
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    if (ms === 20000) return pageDeadline.signal;
    if (ms === 5000 && ++targetCount === 1) return targetDeadline.signal;
    return originalTimeout(ms);
  });
  const origin = "https://audit.example";
  const started: string[] = [];
  const probes = new Map();
  const result = await inspectTarget({ kind: "page", url: origin + "/page", alternates: [] }, [], undefined, {
    probes,
    request: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === "/robots.txt") return new Response(null, { status: 404 });
      if (path === "/page") {
        const links = ["/slow", "/fast-1", "/fast-2", "/fast-3", "/fast-4"];
        return new Response(`<html lang="en"><title>Page</title><h1>Page</h1>${links.map(link => `<a href="${link}">Link</a>`).join("")}</html>`, {
          headers: { "content-type": "text/html" },
        });
      }
      started.push(path);
      const signal = init!.signal!;
      if (path === "/slow") {
        pageDeadline.abort();
        targetDeadline.abort();
        signal.throwIfAborted();
      }
      return new Response(null, { status: path === "/fast-4" ? 404 : 200 });
    },
  });
  assert.deepEqual(started, ["/slow", "/fast-1", "/fast-2", "/fast-3", "/fast-4"]);
  assert.ok(!probes.has(origin + "/slow"));
  assert.deepEqual(result.issues.filter(item => ["Link request failed", "Link check limit", "Broken internal link"].includes(item.rule)), [
    { rule: "Broken internal link", evidence: "404 · " + origin + "/fast-4" },
    { rule: "Link check limit", evidence: "4 / 5\nTimed out (1)\n" + origin + "/slow" },
  ]);
});

test("crawler-specific HTTP indexing directives affect only the audited search bots", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const url = "https://audit.example/page";
  for (const [header, blocked] of [["archivebot: noindex, nofollow", false], ["max-snippet:0, noindex", true],
    ["archivebot: noindex, googlebot: noindex", true]] as const) {
    const result = await inspectTarget({kind: "page", url, alternates: []}, [], undefined, {
      request: async input => String(input).endsWith("/robots.txt") ? new Response(null, {status: 404}) :
        new Response('<html lang="en"><link rel="canonical" href="/page"><title>Page</title><meta name="description" content="Page"><h1>Page</h1>', {
          headers: {"content-type": "text/html", "x-robots-tag": header},
        }),
    });
    assert.equal(result.issues.some(issue => issue.rule === "Indexing blocked"), blocked, header);
    assert.equal(result.signals?.indexable, !blocked, header);
  }
});

test("separates Google and Bing robots signals and recognizes expired Google search visibility", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const url = "https://audit.example/page";
  async function scan(header: string, meta = "") {
    const body = `<html lang="en"><link rel="canonical" href="/page"><title>Page</title>${meta}
      <script type="application/ld+json">{"@type":"Product","name":"Widget"}</script><h1>Page</h1>`;
    return inspectTarget({ kind: "page", url, alternates: [] }, [], undefined, {
      outsideSitemap: true,
      request: async input => String(input).endsWith("/robots.txt") ? new Response(null, { status: 404 })
        : new Response(body, { headers: { "content-type": "text/html", "x-robots-tag": header } }),
    });
  }
  for (const [header, meta] of [["bingbot: noindex", ""], ["", '<meta name="bingbot" content="noindex">']]) {
    const result = await scan(header, meta);
    assert.ok(result.issues.some(i => i.rule === "Review product sitemap inclusion"));
    assert.equal(result.signals?.googleIndexable, true);
    assert.ok(result.issues.some(i => i.rule === "Indexing blocked" && /Bingbot/.test(i.evidence)));
  }
  const blocked = await scan("googlebot: noindex");
  assert.equal(blocked.signals?.googleIndexable, false);
  assert.ok(!blocked.issues.some(i => i.rule === "Review product sitemap inclusion"));
  const expired = await scan("googlebot: unavailable_after: Sun, 06 Nov 1994 08:49:37 GMT, nofollow");
  assert.ok(expired.issues.some(i => i.rule === "Search visibility expired" && i.evidence.includes("1994")));
  assert.ok(!expired.issues.some(i => i.rule === "Review product sitemap inclusion"));
  const expiredMeta = await scan("", '<meta name="robots" content="unavailable_after: 1999-01-01">');
  assert.ok(expiredMeta.issues.some(i => i.rule === "Search visibility expired"));
  for (const header of [
    "googlebot: unavailable_after: 2099-01-01",
    "bingbot: unavailable_after: 1999-01-01",
    "not-noindex, unavailable_after: noindex",
    "googlebot: unavailable_after: Sun, 31 Feb 1999 08:49:37 GMT",
  ]) {
    const result = await scan(header);
    assert.ok(!result.issues.some(i => i.rule === "Search visibility expired" || i.rule === "Indexing blocked"), header);
    assert.equal(result.signals?.googleIndexable, true);
  }
});

test("opens audit results on the environment being inspected", () => {
  const url = "https://audit.example/en/products?q=blue#details";
  assert.equal(auditPageUrl(url, true), "http://localhost:3000/en/products?q=blue#details");
  assert.equal(auditPageUrl(url, false), url);
});

test("copy checks compare the primary product and retain model names and valid English punctuation", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const origin = "https://copy.example";
  const alternates = ["en","ja"].map(hreflang => ({ hreflang, href: origin + "/" + hreflang }));
  async function check(locale: string, name: string, description: string, translated = name) {
    const url = origin + "/" + locale;
    const result = await inspectTarget({ kind: "page", url, alternates }, [], undefined, {
      request: async input => {
        const href = String(input);
        if (href.endsWith("/robots.txt")) return new Response(null, { status: 404 });
        const product = { "@type": "Product", aggregateRating: { "@type": "AggregateRating", ratingCount: 2, ratingValue: 5 },
          name: href === url ? name : translated };
        return new Response('<html lang="' + href.slice(-2) + '"><title>Example</title><meta name="description" content="' + description + '">' +
          '<link rel="canonical" href="' + href + '">' + alternates.map(link => '<link rel="alternate" hreflang="' + link.hreflang + '" href="' + link.href + '">').join("") +
          '<script type="application/ld+json">' + JSON.stringify({ "@graph": [product] }) + '</script><h1>Example</h1>', { headers: { 'content-type': 'text/html' } });
      },
    });
    return result.issues.map(f => f.rule);
  }
  assert.deepEqual(await check("ja", "Thermal Synthetic Paper", "thermal  synthetic paper"),
    ["Description repeats page name", "Review untranslated product name"]);
  assert.deepEqual(await check("en", "Widget", "Improves tear resistance.It's suitable for repairs."), ["Review description sentence spacing"]);
  assert.deepEqual(await check("en", "Widget", "Details at example.com. It's suitable for repairs."), []);
  assert.deepEqual(await check("ja", "FSDU", "An independent product description."), []);
  assert.deepEqual(await check("ja", "Thermal Paper", "An independent product description.", "Thermal Synthetic Paper"), []);
});

test("structured data findings compare the localized home recipe and the actual list card links", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const url = "https://audit.example/fr/catalog?page=2";
  const recipe = ["{{ list.itemList }}"];
  const cards = '<div data-seo-list><div data-seo-item><a data-seo-link href="/fr/a"><span data-seo-name>A</span></a></div></div>';
  const rows = [{ "@type": "ListItem", position: 1, name: "A", url: "https://audit.example/fr/a" }];
  const list = { "@type": "ItemList", itemListElement: rows };
  async function inspect(html: string, blocks: unknown[], config: unknown, home = false) {
    const result = await inspectTarget({ kind: "page", url, alternates: [] }, [], undefined, {
      home, configuredJsonLd: config, request: async input => new Response(String(input) === url
        ? '<html lang="fr"><script type="application/ld+json">' + JSON.stringify({ "@graph": blocks }) + '</script>' + html
        : "", { headers: { "content-type": "text/html" } }),
    });
    return result.issues.filter(f => /ItemList|Organization/.test(f.rule));
  }
  assert.deepEqual(await inspect(cards, [list], recipe), []);
  const graphRecipe = [{ "@graph": ["{{ list.itemList }}"] }];
  assert.deepEqual(await inspect(cards, [list], graphRecipe), []);
  assert.match((await inspect(cards, [], graphRecipe))[0]!.evidence, /found 0/);
  assert.deepEqual(await inspect(cards, [list], [{ "@graph": ["{{ list.itemList | default: null }}"] }]), []);
  assert.match((await inspect(cards, [], recipe))[0]!.evidence, /found 0/);
  assert.match((await inspect(cards, [{ ...list, itemListElement: [{...rows[0], url: "/en/a"}] }], recipe))[0]!.evidence, /item 1 url.*fr\/a.*en\/a/);
  assert.equal((await inspect(cards, [list], []))[0]?.rule, "Unexpected ItemList");
  assert.equal((await inspect("<div data-seo-list></div>", [list], recipe))[0]?.rule, "Unexpected ItemList");
  assert.deepEqual(await inspect("<div data-seo-list></div>", [], recipe), []);
  assert.equal((await inspect("", [], recipe))[0]?.rule, "ItemList markup unavailable");
  const org = { "@type": "Organization", "@id": "https://audit.example/#org", name: "Maison", sameAs: ["https://profile.example/maison"], url: "https://audit.example/", logo: "https://audit.example/logo.png" };
  const brand = '<a data-seo-brand="Maison"><img src="/logo.png"></a>';
  assert.deepEqual(await inspect(brand, [org], [{...org, name: "{{ site.fields.title }}"}], true), []);
  assert.equal((await inspect(brand, [org], [], true))[0]?.rule, "Homepage Organization not configured");
  for (const key of ["name","url","@id","logo"]) {
    assert.match((await inspect(brand, [{...org, [key]: "wrong"}], [org], true))[0]!.evidence, new RegExp(key));
  }
});

test("localized titles compare site names and page copy across alternate domains and pagination formats", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const source = "https://en.example/products?page=2";
  const url = "https://fr.example/produits/page/2";
  const alternates = [{hreflang: "en", href: source}, {hreflang: "fr", href: url}];
  const links = alternates.map(a => `<link rel="alternate" hreflang="${a.hreflang}" href="${a.href}">`).join("");
  async function inspect(local: string, original = "Industrial widgets | Example – Page 2") {
    const result = await inspectTarget({kind: "page", url, alternates}, [], undefined, {
      sourceLocale: "en", request: async input => {
        const href = String(input);
        if (href.endsWith("/robots.txt")) return new Response(null, {status:404});
        const fr = href === url;
        return new Response(`<html lang="${fr ? "fr" : "en"}"><head><title>${fr ? local : original}</title>
          <meta property="og:site_name" content="${fr ? "Exemple" : "Example"}">${links}</head></html>`, {headers: {"content-type": "text/html"}});
      },
    });
    return result.issues.filter(item => /site name|untranslated page title/.test(item.rule));
  }
  const found = await inspect("Industrial widgets | Example | Exemple – Page 2");
  assert.deepEqual(found.map(v => v.rule), ["Repeated site name in title", "Review untranslated page title"]);
  assert.ok(found.every(v => v.evidence.includes(source)));
  assert.deepEqual(await inspect("Rubans industriels | Exemple – Page 2"), []);
  assert.deepEqual(await inspect("PX-21 | Exemple – Page 2","PX-21 | Example – Page 2"), []);
});

test("distinguishes missing product snippet fields, sitemap inclusion and homepage identity links", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const url = "https://sample.example/";
  async function inspect(entities: unknown[], outsideSitemap: boolean) {
    const result = await inspectTarget({kind:"page",url,alternates:[]}, [], undefined, {
      home:true, outsideSitemap, configuredJsonLd:entities, request:async input => String(input).endsWith("/robots.txt")
        ? new Response(null,{status:404}) : new Response(`<link rel="canonical" href="${url}"><script type="application/ld+json">${JSON.stringify({"@graph":entities})}</script>`, {headers: {"content-type": "text/html"}}),
    });
    return result.issues.filter(f => f.rule.startsWith("Review") && f.rule !== "Review Product snippet recommendations").map(f => f.rule);
  }
  const org = {"@type":"Organization", name:"Example"};
  const product = {"@type":"Product",name:"Sample widget"};
  assert.deepEqual(await inspect([org, product],true),["Review Organization identity links","Review Product snippet eligibility","Review product sitemap inclusion"]);
  assert.deepEqual(await inspect([{...org,sameAs:"https://profiles.example/example"},{...product,
    image:"https://sample.example/product.jpg",offers:{"@type":"Offer",price:10,priceCurrency:"USD"}}],false),[]);
  assert.deepEqual(await inspect([{...org,sameAs:"https://profiles.example/example"},{"@type":"CollectionPage", about:product}],false),[]);
  const exempt = await inspectTarget({ kind: "page", url, alternates: [] }, [], undefined, {
    outsideSitemap: true,
    configuredJsonLd: [product, { "@type": "Organization" }],
    productSnippetCheck: false,
    request: async input => String(input).endsWith("/robots.txt")
      ? new Response(null, { status: 404 })
      : new Response(`<link rel="canonical" href="${url}"><script type="application/ld+json">${JSON.stringify(product)}</script><script type="application/ld+json">{</script>`,
        { headers: { "content-type": "text/html" } }),
  });
  assert.deepEqual(exempt.issues.filter(f => /JSON-LD|Product snippet|sitemap inclusion/.test(f.rule)).map(f => f.rule).sort(),
    ["Invalid JSON-LD", "Missing configured JSON-LD type", "Review Product snippet exemption", "Review product sitemap inclusion"]);
});

test("validates the required fields for each Product snippet alternative in public HTML", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const url = "https://sample.example/widget";
  const product = { "@type": "Product", name: "Widget" };
  const offer = { "@type": "Offer" };
  const aggregate = { "@type": "AggregateRating" };
  const review = { "@type": "Review" };
  const author = { "@type": "Person", name: "Alex Lee" };
  const rating = { "@type": "Rating", ratingValue: "4.5" };
  const notes = (name: string) => ({ "@type": "ItemList", itemListElement: [{ "@type": "ListItem", name }] });
  const eligibility = "Review Product snippet eligibility";
  const exemption = "Review Product snippet exemption";

  async function scanGraph(blocks: unknown[], productSnippetCheck = true, configuredJsonLd?: unknown) {
    const scripts = blocks.map(block => `<script type="application/ld+json">${JSON.stringify(block)}</script>`).join("");
    return inspectTarget({ kind: "page", url, alternates: [] }, [], undefined, {
      productSnippetCheck,
      configuredJsonLd,
      request: async input => String(input).endsWith("/robots.txt")
        ? new Response(null, { status: 404 })
        : new Response(`<link rel="canonical" href="${url}">${scripts}`, { headers: { "content-type": "text/html" } }),
    });
  }

  async function findings(blocks: unknown[], productSnippetCheck = true, configuredJsonLd?: unknown) {
    const result = await scanGraph(blocks, productSnippetCheck, configuredJsonLd);
    return result.issues.filter(finding => (finding.rule.startsWith("Review Product snippet") && finding.rule !== "Review Product snippet recommendations") ||
      finding.rule === "Missing configured JSON-LD type");
  }

  const invalidCases = [
    { node: { ...product, name: " ", offers: { ...offer, price: 9 } }, evidence: /missing name/ },
    { node: { ...product, offers: { ...offer, priceCurrency: "USD" } }, evidence: /offers: price or priceSpecification.price/ },
    { node: { ...product, offers: { ...offer, price: "Contact us", priceSpecification: { price: 9 } } }, evidence: /offers: price must/ },
    { node: { ...product, offers: { "@type": "AggregateOffer", lowPrice: 4, priceCurrency: "ZZZ" } }, evidence: /offers: priceCurrency/ },
    { node: { ...product, offers: { "@type": "AggregateOffer", priceCurrency: "USD" } }, evidence: /offers: lowPrice/ },
    { node: { ...product, aggregateRating: { ...aggregate, ratingValue: 5 } }, evidence: /ratingCount or reviewCount/ },
    { node: { ...product, aggregateRating: { ...aggregate, ratingValue: 5, reviewCount: 0 } }, evidence: /positive integer/ },
    { node: { ...product, aggregateRating: { ...aggregate, ratingValue: 6, ratingCount: 3 } }, evidence: /within the rating scale/ },
    { node: { ...product, review: { ...review, reviewRating: rating } }, evidence: /review: author/ },
    { node: { ...product, review: { ...review, author, reviewRating: { "@type": "Rating" } } }, evidence: /reviewRating.ratingValue/ },
    { node: { ...product, review: { ...review, author, positiveNotes: notes("Easy to apply") } }, evidence: /at least two statements/ },
  ];
  for (const { node, evidence } of invalidCases) {
    for (const enabled of [true, false]) {
      const [finding, ...others] = await findings([node], enabled);
      assert.ok(finding);
      assert.equal(finding.rule, eligibility);
      assert.match(finding.evidence, evidence);
      assert.deepEqual(others, []);
    }
  }

  const validCases = [
    { ...product, offers: { ...offer, price: 0 } },
    { ...product, offers: { ...offer, priceSpecification: { "@type": "UnitPriceSpecification", price: "4.50" } } },
    { ...product, offers: { "@type": "AggregateOffer", lowPrice: "8.50", priceCurrency: "JPY" } },
    { ...product, aggregateRating: { ...aggregate, ratingValue: "92%", ratingCount: "12" } },
    { ...product, aggregateRating: { ...aggregate, ratingValue: "8/10", reviewCount: 5 } },
    { ...product, aggregateRating: { ...aggregate, ratingValue: 8, bestRating: 10, reviewCount: 5 } },
    { ...product, review: { ...review, author, reviewRating: rating } },
    { ...product, review: { ...review, author, positiveNotes: notes("Easy to apply"), negativeNotes: notes("Leaves residue") } },
    { ...product, offers: { ...offer }, review: [{ ...review }, { ...review, author, reviewRating: rating }] },
    { "@type": "WebPage", name: "Quote request" },
  ];
  for (const node of validCases) assert.deepEqual(await findings([node]), []);

  const missing = "Widget: missing offers, review or aggregateRating";
  assert.deepEqual(await findings([product]), [{ rule: eligibility, evidence: missing }]);
  assert.deepEqual(await findings([product], false), [{ rule: exemption, evidence: missing }]);
  assert.deepEqual(await findings([{ "@type": "WebPage", mainEntity: product }]), [{ rule: eligibility, evidence: missing }]);
  assert.deepEqual(await findings([{ "@type": "CollectionPage", about: product }]), []);
  assert.deepEqual(await findings([
    { "@context": { "@base": "/products/" }, "@graph": [
      { "@type": "ItemPage", mainEntity: { "@id": "#widget" } },
      { ...product, "@id": "#widget", offers: { "@id": "offers#widget" } },
    ] },
    { "@id": "https://sample.example/products/offers#widget", ...offer, priceSpecification: { "@id": "#price" } },
    { "@id": "#price", "@type": "UnitPriceSpecification", price: 40 },
  ]), []);

  const expanded = { "https://schema.org/name": "Widget", "@type": "https://schema.org/Product",
    "https://schema.org/offers": { "@type": "https://schema.org/Offer", "https://schema.org/price": { "@value": "9" } } };
  assert.deepEqual(await findings([expanded], true, [product]), []);
  const aliased = {
    "@context": { sc: "https://schema.org/", label: "sc:name", quote: { "@id": "sc:offers" } },
    "@type": "sc:Product", label: "Widget", quote: { "@type": "sc:Offer", "sc:price": 9 },
  };
  assert.deepEqual(await findings([aliased], true, [product]), []);
  assert.deepEqual(await findings([{ ...product, offers: { ...offer, price: 9 } }], true, [aliased]), []);
  const propertyScoped = {
    "@context": {
      "@vocab": "https://schema.org/",
      quote: { "@id": "offers", "@context": { cost: "price" } },
    },
    ...product,
    quote: { ...offer, cost: 9 },
  };
  assert.deepEqual(await findings([propertyScoped], true, [product]), []);
  const locallyScopedQuote = (propagate: boolean) => ({
    "@context": {
      "@vocab": "https://schema.org/",
      quote: { "@id": "offers", "@context": {
        "@propagate": propagate, pricing: "priceSpecification", cost: "price",
      } },
    },
    ...product,
    quote: { ...offer, pricing: { "@type": "UnitPriceSpecification", cost: 9 } },
  });
  assert.deepEqual(await findings([locallyScopedQuote(true)]), []);
  assert.deepEqual(await findings([locallyScopedQuote(false)]), [{
    rule: eligibility,
    evidence: "Widget: offers: price or priceSpecification.price must be a non-negative number",
  }]);
  assert.deepEqual(await findings([
    { "@context": { "@vocab": "https://schema.org/", quotes: { "@id": "offers", "@type": "@id" } },
      ...product, quotes: ["#quote"] },
    { "@id": "#quote", ...offer, price: 9 },
  ]), []);
  const typeScoped = (propagate: boolean) => ({
    "@context": {
      "@vocab": "https://schema.org/",
      kind: "@type",
      TapeProduct: {
        "@id": "Product",
        "@context": { "@propagate": propagate, label: "name", deal: "offers", cost: "price" },
      },
    },
    kind: "TapeProduct",
    label: "Widget",
    deal: { ...offer, cost: 9 },
  });
  assert.deepEqual(await findings([typeScoped(true)], true, [product]), []);
  assert.deepEqual((await scanGraph([typeScoped(true)])).signals?.schemaTypes, ["Offer", "Product"]);
  assert.deepEqual(await findings([typeScoped(false)]), [
    { rule: eligibility, evidence: "Widget: offers: price or priceSpecification.price must be a non-negative number" },
  ]);
  assert.deepEqual(await findings([{
    "@context": [{ sc: "https://schema.org/" }, {
      "@vocab": "sc:", canonicalOffer: "sc:offers", quote: "canonicalOffer",
    }],
    ...product,
    quote: { ...offer, price: 9 },
  }], true, [product]), []);
  assert.deepEqual((await scanGraph([{
    "@context": { sc: "https://schema.org/", "@vocab": "sc:" },
    ...product,
  }])).signals?.schemaTypes, ["sc:Product"]);
  assert.deepEqual(await findings([{
    "@context": { "@vocab": "https://schema.org/", cost: "price", sc: "https://schema.org/" },
    ...product,
    offers: {
      "@context": { "@vocab": "https://other.example/", sc: "https://other.example/" },
      "@type": "https://schema.org/Offer",
      cost: 9,
    },
  }]), []);
  assert.deepEqual(await findings([
    { "@context": { "@vocab": "https://schema.org/", quote: { "@id": "offers", "@type": "@vocab" },
      currentQuote: "https://sample.example/widget#current" },
      ...product, quote: "currentQuote" },
    { "@id": "#current", ...offer, price: 9 },
  ]), []);
  const mappedProduct = {
    "@context": {
      "@vocab": "https://schema.org/",
      labels: { "@id": "name", "@container": "@language" },
      quotes: { "@id": "offers", "@container": ["@id", "@set"] },
    },
    "@type": "Product",
    labels: { "en": "Widget", "ja": ["\u30a6\u30a3\u30b8\u30a7\u30c3\u30c8"] },
    quotes: { "#regular-quote": { "@type": "Offer", price: 9 } },
  };
  assert.deepEqual(await findings([mappedProduct], true, [propertyScoped]), []);
  assert.deepEqual(await findings([
    { ...mappedProduct, quotes: { "#regular-quote": { "@type": "Offer" } } },
    { "@id": "#regular-quote", price: 9 },
  ]), []);
  const quoteMap = (definition: Record<string, unknown>, quotes: unknown) => ({
    "@context": {
      "@vocab": "https://schema.org/",
      quotes: { "@id": "offers", ...definition },
      noIndex: "@none",
      cost: "price",
      RetailQuote: { "@id": "Offer", "@context": { amount: "price" } },
    },
    ...product,
    quotes,
  });
  assert.deepEqual(await findings([quoteMap({ "@container": ["@set", "@index"] }, {
    retail: [{ ...offer, price: 9 }],
  })]), []);
  const missingMappedPrice = [{ rule: eligibility, evidence: "Widget: offers: price or priceSpecification.price must be a non-negative number" }];
  assert.deepEqual(await findings([quoteMap({ "@container": "@index" }, { "9": offer })]), missingMappedPrice);
  assert.deepEqual(await findings([quoteMap({ "@container": "@index", "@index": "cost" }, {
    "9": offer,
  })]), []);
  assert.deepEqual(await findings([quoteMap({ "@container": "@index", "@index": "cost" }, {
    noIndex: offer,
  })]), missingMappedPrice);
  const propertyIndex = quoteMap({ "@container": "@index", "@index": "cost" }, { "9": offer });
  assert.deepEqual(await findings([quoteMap({
    "@container": "@index", "@index": "cost", "@context": { cost: "name" },
  }, { "9": offer })]), []);
  for (const type of ["@id", "@json"]) {
    assert.deepEqual(await findings([{
      ...propertyIndex,
      "@context": { ...propertyIndex["@context"], cost: { "@id": "price", "@type": type } },
    }]), [{ rule: eligibility, evidence: "Widget: offers: price must be a non-negative number" }]);
  }
  assert.deepEqual(await findings([quoteMap({ "@container": "@type" }, {
    RetailQuote: { amount: 9, "@type": "Thing" },
  })]), []);
  assert.deepEqual((await scanGraph([quoteMap({ "@container": "@type" }, {
    RetailQuote: { amount: 9, "@type": "Thing" },
  })])).signals?.schemaTypes, ["Offer", "Product", "Thing"]);
  const propertyScopedTypeMap = quoteMap({ "@container": "@type", "@context": { amount: "price" } }, {
    RetailQuote: { amount: 9 },
  });
  assert.deepEqual(await findings([{
    ...propertyScopedTypeMap,
    "@context": { ...propertyScopedTypeMap["@context"], RetailQuote: { "@id": "Offer", "@context": { amount: "name" } } },
  }]), []);
  assert.deepEqual(await findings([quoteMap({ "@container": "@type" }, {
    RetailQuote: { priceSpecification: { "@type": "PriceSpecification", amount: 9 } },
  })]), missingMappedPrice);
  assert.deepEqual(await findings([{ ...product, offers: { "@list": [{ ...offer, price: 9 }] } }]), []);
  assert.deepEqual(await findings([{
    "@context": { "@vocab": "https://schema.org/", details: "@nest" },
    details: [{ "@type": "Product", name: "Widget" }, { "@nest": { offers: { ...offer, details: { price: 9 } } } }],
  }], true, [product]), []);
  const withLiteral = await scanGraph([{
    "@context": { "@vocab": "https://schema.org/", snapshot: { "@id": "description", "@type": "@json" } },
    "@type": "WebPage",
    snapshot: { "@graph": [{ "@id": "#quote", ...offer, price: 9 }, { "@type": "Product", name: "Product in JSON" }] },
    description: { "@type": "@json", "@value": { "@type": "Product", name: "Literal product" } },
    mainEntity: { ...product, offers: { "@id": "#quote" } },
  }]);
  assert.deepEqual(withLiteral.signals?.schemaTypes, ["Product", "WebPage"]);
  assert.match(withLiteral.issues.find(finding => finding.rule === eligibility)?.evidence ?? "", /expected Offer or AggregateOffer/);
  assert.deepEqual(await findings([{
    "@context": {
      "@vocab": "https://schema.org/",
      snapshot: { "@id": "offers", "@type": "@json" },
    },
    ...product,
    snapshot: { ...offer, price: 9 },
  }], false), [{ rule: eligibility, evidence: "Widget: offers: expected Offer or AggregateOffer" }]);
  assert.deepEqual(await findings([{
    "@context": { "@vocab": "https://other.example/" },
    "@type": "https://schema.org/Product",
    "https://schema.org/name": "Widget",
    "https://schema.org/offers": {
      "@type": "https://schema.org/Offer",
      price: 9,
    },
  }]), [{ rule: eligibility, evidence: "Widget: offers: price or priceSpecification.price must be a non-negative number" }]);
  assert.deepEqual(await findings([{
    "@context": { "@vocab": "https://other.example/" },
    "@graph": { "@context": "https://schema.org", ...product, offers: { ...offer, price: 9 } },
  }]), []);
  assert.deepEqual(await findings([
    { "@id": "#widget", ...product, offers: { ...offer, price: 9 } },
    { "@id": "#widget", "@type": "Thing", offers: { ...offer } },
  ]), []);
  const namedGraph = (id: string, ...nodes: unknown[]) => ({ "@id": id, "@graph": nodes });
  const productWithQuote = { ...product, "@id": "#widget", offers: { "@id": "#quote" } };
  const quoteDefinition = { ...offer, "@id": "#quote", price: 9 };
  const reverseContext = {
    "@vocab": "https://schema.org/",
    buyerProduct: { "@reverse": "https://schema.org/offers" },
  };
  const reverseQuote = { "@context": reverseContext, ...quoteDefinition, buyerProduct: { "@id": "#widget" } };
  assert.deepEqual(await findings([{ ...product, "@id": "#widget" }, reverseQuote]), []);
  assert.deepEqual(await findings([{
    "@context": reverseContext,
    ...quoteDefinition,
    "@reverse": { offers: { ...product, "@id": "#widget" } },
  }], true, [product]), []);
  assert.deepEqual(await findings([{
    "@context": reverseContext,
    ...product,
    "@reverse": { buyerProduct: quoteDefinition },
  }]), []);
  assert.deepEqual(await findings([
    { ...product, "@id": "#widget" },
    {
      "@context": { "@vocab": "https://schema.org/", quotes: { "@id": "offers", "@type": "@id" } },
      ...quoteDefinition,
      "@reverse": { quotes: "#widget" },
    },
  ]), []);
  assert.deepEqual(await findings([{
    "@context": { "@vocab": "https://schema.org/" },
    "@type": "ProductGroup",
    name: "Widget group",
    productGroupID: "WIDGET",
    "@reverse": { isVariantOf: { ...product, sku: "WIDGET-01", offers: quoteDefinition } },
  }]), []);
  assert.deepEqual(await findings([{
    "@context": { "@vocab": "https://schema.org/", offers: { "@reverse": "https://schema.org/offers" } },
    ...product,
    offers: quoteDefinition,
  }]), [{ rule: eligibility, evidence: missing }]);
  assert.deepEqual(await findings([
    namedGraph("#retail", { ...product, "@id": "#widget" }),
    namedGraph("#wholesale", reverseQuote),
  ]), [{ rule: eligibility, evidence: missing }]);
  assert.deepEqual(await findings([
    namedGraph("#retail", productWithQuote, { ...quoteDefinition, price: undefined }),
    namedGraph("#wholesale", quoteDefinition),
  ]), [{ rule: eligibility, evidence: "Widget: offers: price or priceSpecification.price must be a non-negative number" }]);
  assert.deepEqual(await findings([
    namedGraph("#retail", productWithQuote),
    namedGraph("#retail", quoteDefinition),
  ]), []);
  assert.deepEqual(await findings([
    { "@graph": [productWithQuote] },
    { "@graph": [quoteDefinition] },
  ]), []);
  const missingGraphPrice = [{ rule: eligibility, evidence: "Widget: offers: price or priceSpecification.price must be a non-negative number" }];
  assert.deepEqual(await findings([[
    { "@graph": [productWithQuote, { ...quoteDefinition, price: undefined }] },
    { "@graph": [quoteDefinition] },
  ]]), missingGraphPrice);
  assert.deepEqual(await findings([{
    "@graph": [{ "@graph": [productWithQuote, { ...quoteDefinition, price: undefined }] }, { "@graph": [quoteDefinition] }],
  }]), missingGraphPrice);
  assert.deepEqual(await findings([[{ "@graph": [productWithQuote, quoteDefinition] }]]), []);
  assert.deepEqual(await findings([
    { "@context": { "@vocab": "https://schema.org/" }, name: "Retail graph", "@graph": [productWithQuote, { ...quoteDefinition, price: undefined }] },
    quoteDefinition,
  ]), missingGraphPrice);
  const graphContainerPage = (container: string | string[], content: unknown) => ({
    "@context": {
      "@vocab": "https://schema.org/",
      catalog: { "@id": "mainEntity", "@container": container },
    },
    "@type": "WebPage",
    catalog: content,
  });
  assert.deepEqual(await findings([graphContainerPage("@graph", [
    { ...productWithQuote, offers: { "@id": "#quote", "@type": "Offer" } },
    quoteDefinition,
  ])]), missingGraphPrice);
  assert.deepEqual(await findings([graphContainerPage(["@graph", "@id"], {
    "#retail": [productWithQuote, quoteDefinition],
  })]), []);
  assert.deepEqual(await findings([graphContainerPage(["@graph", "@index"], {
    retail: { ...productWithQuote, offers: { "@id": "#quote", "@type": "Offer" } },
    wholesale: quoteDefinition,
  })]), missingGraphPrice);
  const scopedGraphPage = graphContainerPage("@graph", {
    "@type": "Product", label: "Widget", offers: { ...offer, price: 9 },
  });
  assert.deepEqual(await findings([{
    ...scopedGraphPage,
    "@context": { ...scopedGraphPage["@context"], catalog: {
      ...scopedGraphPage["@context"].catalog, "@context": { "@propagate": false, label: "name" },
    } },
  }]), []);
  assert.deepEqual(await findings([
    namedGraph("#retail", productWithQuote, quoteDefinition),
    namedGraph("#wholesale", { ...product, "@id": "#widget", name: "Wholesale widget" }),
  ]), [{ rule: eligibility, evidence: "Wholesale widget: missing offers, review or aggregateRating" }]);
  const groupWithVariant = {
    "@type": "ProductGroup",
    "@id": "#group",
    name: "Widget group",
    productGroupID: "WIDGET",
    hasVariant: { ...productWithQuote, sku: "WIDGET-01" },
  };
  assert.deepEqual(await findings([
    namedGraph("#retail", groupWithVariant, quoteDefinition),
    namedGraph("#wholesale", groupWithVariant, quoteDefinition),
  ]), []);
  assert.deepEqual(await findings([{
    "@type": "WebPage",
    "@included": { "@id": "#widget", ...product },
    mainEntity: { "@id": "#widget" },
  }], true, [product]), [{ rule: eligibility, evidence: missing }]);

  const group = { "@type": "ProductGroup", "@id": "#group", name: "Widget", productGroupID: "WIDGET" };
  const variantLink = { "@type": "Product", url: "/other-color" };
  const localVariant = { ...product, name: "Blue widget", sku: "WIDGET-BLUE", offers: { ...offer } };
  assert.deepEqual(await findings([group], true, [{ ...group, hasVariant: localVariant }]), [
    { rule: "Missing configured JSON-LD type", evidence: "Product" },
    { rule: eligibility, evidence: "Widget: ProductGroup must have a Product variant defined on this page" },
  ]);
  assert.deepEqual(await findings([{ ...group, hasVariant: [localVariant, variantLink] }]), [
    { rule: eligibility, evidence: "Blue widget: offers: price or priceSpecification.price must be a non-negative number" },
  ]);
  assert.deepEqual(await findings([
    group,
    { ...variantLink, isVariantOf: { "@id": "#group" } },
    { ...product, sku: "WIDGET-BLUE", isVariantOf: { "@id": "#group" }, offers: { ...offer, price: 6 } },
  ]), []);
  const samePageVariant = { ...variantLink, url: url + "?color=blue", isVariantOf: { "@id": "#group" } };
  assert.deepEqual((await findings([group, samePageVariant])).map(item => item.rule), [eligibility]);
  const scopedVariant = { ...samePageVariant, isVariantOf: { "@id": url + "#group" } };
  assert.deepEqual((await findings([group, { ...scopedVariant, "@context": { "@base": "/widget/" }, url: "." }]))
    .map(item => item.rule), [eligibility]);
  assert.deepEqual(await findings([
    group,
    { ...scopedVariant, "@context": { "@base": "/colors/" }, url: { "@id": "blue" } },
    { ...product, sku: "WIDGET-RED", inProductGroupWithID: "WIDGET", offers: { ...offer, price: 6 } },
  ]), []);

  const priced = { ...localVariant, offers: { ...offer, price: 6 } };
  const noGroupId = { ...group, productGroupID: undefined };
  assert.deepEqual(await findings([{ ...noGroupId, hasVariant: priced }]), [
    { rule: eligibility, evidence: "Blue widget: missing productGroupID or inProductGroupWithID" },
  ]);
  assert.deepEqual(await findings([{ ...group, hasVariant: { ...priced, sku: undefined } }], false), [
    { rule: eligibility, evidence: "Blue widget: missing a variant product identifier" },
  ]);
  assert.deepEqual(await findings([{ ...group, hasVariant: { ...priced, inProductGroupWithID: "OTHER" } }]), [
    { rule: eligibility, evidence: "Blue widget: inProductGroupWithID does not match productGroupID" },
  ]);
  assert.deepEqual(await findings([{ ...noGroupId, hasVariant: { ...priced, inProductGroupWithID: "WIDGET" } }]), []);
  const red = { ...priced, name: "Red widget" };
  assert.deepEqual((await findings([{ ...group, hasVariant: [priced, red] }])).map(item => item.evidence).sort(), [
    "Blue widget: variant product identifiers are shared by other products in this group",
    "Red widget: variant product identifiers are shared by other products in this group",
  ]);
  assert.deepEqual(await findings([{ ...group, hasVariant: [
    { ...priced, gtin13: "0000000001236" },
    { ...red, gtin13: "0000000004565" },
  ] }]), []);
  assert.deepEqual(await findings([{ ...group, hasVariant: {
    ...priced, sku: undefined, gtin13: "9520123456789",
  } }]), [{
    rule: eligibility,
    evidence: "Blue widget: missing a variant product identifier; gtin13 has an invalid GS1 check digit",
  }]);
  assert.deepEqual(await findings([{ ...group, hasVariant: {
    ...priced, sku: undefined, gtin8: "9520123456788",
  } }]), [{
    rule: eligibility,
    evidence: "Blue widget: missing a variant product identifier; gtin8 must contain exactly 8 digits",
  }]);
  assert.deepEqual(await findings([{ ...group, hasVariant: {
    ...priced, sku: undefined, gtin: { "@id": "https://example.com/01/09520123456788/10/LOT" },
  } }]), []);
  for (const [field, identifier] of Object.entries({
    gtin8: "96385074", gtin12: "036000291452", gtin13: "4006381333931", gtin14: "09520123456788",
  })) {
    assert.deepEqual(await findings([{ ...group, hasVariant: { ...priced, sku: undefined, [field]: identifier } }]), []);
  }
  assert.deepEqual((await findings([{ ...group, hasVariant: [
    { ...priced, sku: undefined, gtin13: "9520123456788" },
    { ...red, sku: undefined, hasGS1DigitalLink: "https://example.com/01/09520123456788/21/SERIAL" },
  ] }])).map(item => item.evidence).sort(), [
    "Blue widget: variant product identifiers are shared by other products in this group",
    "Red widget: variant product identifiers are shared by other products in this group",
  ]);
  assert.deepEqual(await findings([
    { ...priced, inProductGroupWithID: "WIDGET" },
    { ...red, inProductGroupWithID: "OTHER" },
  ]), []);
  assert.deepEqual(await findings([{ ...priced, isVariantOf: { "@id": "#missing-group" } }]), [
    { rule: eligibility, evidence: "Blue widget: isVariantOf must reference a ProductGroup defined on this page" },
  ]);
  assert.deepEqual(await findings([{ ...group, hasVariant: variantLink }]), [
    { rule: eligibility, evidence: "Widget: ProductGroup must have a Product variant defined on this page" },
  ]);
  assert.deepEqual(await findings([{ ...group, name: "", hasVariant: priced }]), [
    { rule: eligibility, evidence: "ProductGroup: missing name" },
  ]);
  assert.deepEqual((await findings([
    { ...group, hasVariant: priced },
    { ...group, "@id": "#another-group", name: "Other widget", hasVariant: { ...red, sku: "OTHER-RED" } },
  ])).map(item => item.evidence).sort(), [
    "Other widget: productGroupID is shared by another ProductGroup on this page",
    "Widget: productGroupID is shared by another ProductGroup on this page",
  ]);
  assert.deepEqual(await findings([{ ...group, productGroupID: ["WIDGET", "OTHER"], hasVariant: priced }]), [
    { rule: eligibility, evidence: "Widget: conflicting productGroupID values" },
  ]);
  assert.deepEqual(await findings([{ ...group, hasVariant: { ...priced, inProductGroupWithID: ["WIDGET", "OLD"] } }]), [
    { rule: eligibility, evidence: "Blue widget: conflicting inProductGroupWithID values" },
  ]);
});

test("reports actionable Product snippet recommendations separately from eligibility errors", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const url = "https://sample.example/widget";
  const product = { "@type": "Product", name: "Widget" };
  const offer = { "@type": "Offer", price: 10 };
  const aggregate = { "@type": "AggregateRating", ratingValue: 4, ratingCount: 3 };
  async function findings(schema: unknown) {
    const result = await inspectTarget({ kind: "page", url, alternates: [] }, [], undefined, {
      request: async input => String(input).endsWith("/robots.txt")
        ? new Response(null, { status: 404 })
        : new Response(`<script type="application/ld+json">${JSON.stringify(schema)}</script>`, { headers: { "content-type": "text/html" } }),
    });
    return result.issues.filter(finding => finding.rule.startsWith("Review Product snippet"));
  }
  const [optional] = await findings({ ...product, offers: offer });
  assert.ok(optional);
  assert.equal(optional.rule, "Review Product snippet recommendations");
  assert.match(optional.evidence, /priceCurrency/);
  assert.match(optional.evidence, /availability/);
  assert.match(optional.evidence, /review or aggregateRating/);
  assert.deepEqual(await findings({ ...product, aggregateRating: aggregate, offers: {
    "@type": "Offer", availability: "InStock", priceSpecification: { "@type": "UnitPriceSpecification", price: 10, priceCurrency: "USD" },
  } }), []);
  assert.deepEqual(await findings({ ...product, aggregateRating: aggregate, offers: {
    ...offer, availability: { "@id": "https://schema.org/InStock" },
    priceSpecification: { "@type": "PriceSpecification", priceCurrency: "USD" },
  } }), []);
  const [expired] = await findings({ ...product, aggregateRating: aggregate, offers: {
    ...offer, priceCurrency: "USD", availability: "Nonsense", priceValidUntil: "2000-02-29",
  } });
  assert.ok(expired);
  assert.equal(expired.rule, "Review Product snippet recommendations");
  assert.match(expired.evidence, /availability.*supported/);
  assert.match(expired.evidence, /priceValidUntil.*expired/);
  const [partial] = await findings({ ...product, aggregateRating: aggregate, offers: { "@type": "Offer", priceCurrency: "USD" } });
  assert.ok(partial);
  assert.equal(partial.rule, "Review Product snippet recommendations");
  assert.match(partial.evidence, /offers: price/);
  const [invalid] = await findings({ ...product, offers: { "@type": "Offer", priceCurrency: "USD" } });
  assert.ok(invalid);
  assert.equal(invalid.rule, "Review Product snippet eligibility");
  assert.deepEqual(await findings({ ...product, aggregateRating: aggregate, gtin13: "9520123456789" }), [
    { rule: "Review Product snippet recommendations", evidence: "Widget: gtin13 has an invalid GS1 check digit" },
  ]);
  assert.deepEqual(await findings({
    "@type": "ProductGroup", name: "Widget group", productGroupID: "WIDGET",
    hasVariant: { ...product, sku: "WIDGET-BLUE", aggregateRating: aggregate, gtin13: "9520123456789" },
  }), [{ rule: "Review Product snippet recommendations", evidence: "Widget: gtin13 has an invalid GS1 check digit" }]);
  const author = { "@type": "Person", name: "Alex Lee" };
  const ratedReview = { "@type": "Review", author, reviewRating: { "@type": "Rating", ratingValue: 4 } };
  const notes = (...statements: unknown[]) => ({ "@type": "ItemList", itemListElement: statements });
  const statement = { "@type": "ListItem", name: "Easy to apply", position: 1 };
  const [shortNotes] = await findings({ ...product, review: { ...ratedReview, positiveNotes: notes(statement) } });
  assert.equal(shortNotes?.rule, "Review Product snippet recommendations");
  assert.match(shortNotes?.evidence ?? "", /at least two statements/);
  const [missingPosition] = await findings({ ...product, review: { ...ratedReview, positiveNotes: notes(
    statement, { "@type": "ListItem", name: "Easy to remove" },
  ) } });
  assert.equal(missingPosition?.rule, "Review Product snippet recommendations");
  assert.match(missingPosition?.evidence ?? "", /itemListElement.position/);
  const editorialReview = { "@type": "Review", author };
  const [repeatedStatement] = await findings({ ...product, review: { ...editorialReview, positiveNotes: notes(
    statement, { ...statement, name: " Easy  to apply ", position: 2 },
  ) } });
  assert.equal(repeatedStatement?.rule, "Review Product snippet eligibility");
  assert.match(repeatedStatement?.evidence ?? "", /at least two statements/);
  const twoNotes = { positiveNotes: notes(statement), negativeNotes: notes({ ...statement, name: "Leaves residue" }) };
  assert.deepEqual(await findings({ ...product, review: { ...editorialReview, ...twoNotes } }), []);
  const [invalidRating] = await findings({
    ...product, review: { ...editorialReview, ...twoNotes, reviewRating: { "@type": "Rating", ratingValue: 9 } },
  });
  assert.equal(invalidRating?.rule, "Review Product snippet recommendations");
  assert.match(invalidRating?.evidence ?? "", /reviewRating.ratingValue/);
  const [unnamedNote] = await findings({ ...product, review: {
    ...ratedReview, ...twoNotes, negativeNotes: notes({ "@type": "ListItem", position: 1 }),
  } });
  assert.equal(unnamedNote?.rule, "Review Product snippet recommendations");
  assert.match(unnamedNote?.evidence ?? "", /negativeNotes.itemListElement.*named ListItems/);
});

test("audits breadcrumb, video, article and merchant markup from the fetched HTML", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const { countsAsAuditIssue } = await import("@service/features/cms/seo-audit/rules.ts");
  const url = "https://sample.example/watch";
  async function scan(html: string) {
    const result = await inspectTarget({ kind: "page", url, alternates: [] }, [], undefined, {
      request: async input => String(input).endsWith("/robots.txt") ? new Response(null, { status: 404 })
        : new Response(html, { headers: { "content-type": "text/html" } }),
    });
    return result.issues.filter(finding => /breadcrumb markup|video markup|Article markup|Merchant listing markup/.test(finding.rule));
  }
  const script = (value: unknown) => '<script type="application/ld+json">' + JSON.stringify(value) + '</script>';
  const crumb = { "@type": "ListItem", position: 1, name: "Products", item: "https://sample.example/products" };
  const bread = { "@type": "BreadcrumbList", itemListElement: [crumb, { "@type": "ListItem", position: 2, name: "Watch" }] };
  const video = { "@type": "VideoObject", name: "Watch", thumbnailUrl: "https://sample.example/image.jpg", uploadDate: "2024-02-29T08:00:01-05:00" };
  const article = { "@type": "BlogPosting", headline: "Watch", image: video.thumbnailUrl, datePublished: "2024-02-29",
    author: { "@type": "Person", name: "Alex Lee" } };
  const item = { "@type": "Product", name: "Watch", image: video.thumbnailUrl,
    offers: { "@type": "Offer", price: 99, priceCurrency: "USD" } };
  assert.deepEqual(await scan(script([bread, video, article, item])), []);
  assert.deepEqual(await scan(script({ ...bread, itemListElement: [...bread.itemListElement].reverse() })), []);
  const invalid = await scan(script([
    { ...bread, itemListElement: [{ ...crumb, item: undefined }, { ...crumb, item: "", position: 1 }] },
    { ...video, uploadDate: "2025-02-29" },
    { "@type": "Article", headline: "Watch" },
    { ...item, image: undefined, offers: { ...item.offers, price: 0 } },
  ]));
  assert.deepEqual(invalid.map(finding => finding.rule).sort(),
    ["Invalid breadcrumb markup", "Invalid video markup", "Review Article markup", "Review Merchant listing markup"]);
  assert.ok(invalid.find(finding => finding.rule === "Invalid breadcrumb markup")?.evidence.includes("positions"));
  assert.ok(invalid.find(finding => finding.rule === "Invalid video markup")?.evidence.includes("uploadDate"));
  assert.deepEqual(invalid.filter(finding => countsAsAuditIssue(finding.rule)).map(finding => finding.rule).sort(),
    ["Invalid breadcrumb markup", "Invalid video markup"]);
  assert.match((await scan('<main itemscope itemtype="https://schema.org/VideoObject"><meta itemprop="name" content="Watch"></main>'))[0]?.evidence ?? "",
    /^Microdata · .*thumbnailUrl/);
  assert.match((await scan('<main vocab="https://schema.org/" typeof="BreadcrumbList"></main>'))[0]?.evidence ?? "",
    /^RDFa · .*at least two/);
  const microArticle = `<article itemscope itemtype="https://schema.org/NewsArticle">
    <h1 itemprop="headline">Watch</h1><img itemprop="image" src="/cover.jpg" alt="">
    <span itemprop="datePublished" content="2024-02-29T08:00:00+08:00">February 29</span>
    <div itemprop="author" itemscope itemtype="https://schema.org/Person"><span itemprop="name">Alex Lee</span></div>
  </article>`;
  assert.deepEqual(await scan(microArticle), []);
  assert.match((await scan(script({ ...article, dateModified: "yesterday" })))[0]?.evidence ?? "", /dateModified/);
  const details = { "@type": "UnitPriceSpecification", price: 99, priceCurrency: "USD" };
  assert.deepEqual(await scan(script({ ...item, offers: { "@type": "Offer", priceSpecification: details } })), []);
  for (const offers of [
    { "@type": "Offer", price: 99, priceSpecification: details },
    { "@type": "Offer", priceSpecification: { ...details, priceType: "https://schema.org/StrikethroughPrice" } },
    { "@type": "Offer", priceSpecification: { ...details, validForMemberTier: { "@id": "#tier" } } },
  ]) {
    assert.deepEqual((await scan(script({ ...item, offers }))).map(finding => finding.rule), ["Review Merchant listing markup"]);
  }
});

test("audits Product snippets in HTML Microdata and preserves the JSON-LD recipe check", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const url = "https://sample.example/widget";
  const html = (body: string) => `<link rel="canonical" href="${url}">${body}`;
  async function scan(body: string, options: { productSnippetCheck?: boolean; configuredJsonLd?: unknown; outsideSitemap?: boolean } = {}) {
    const result = await inspectTarget({ kind: "page", url, alternates: [] }, [], undefined, {
      ...options,
      request: async input => String(input).endsWith("/robots.txt")
        ? new Response(null, { status: 404 })
        : new Response(html(body), { headers: { "content-type": "text/html" } }),
    });
    return {
      issues: result.issues.filter(finding => /Product snippet|configured JSON-LD type|product sitemap inclusion/.test(finding.rule) &&
        finding.rule !== "Review Product snippet recommendations"),
      types: result.signals?.schemaTypes ?? [],
    };
  }
  const missing = '<article itemscope itemtype="https://schema.org/Product"><h1 itemprop="name">Sample widget</h1></article>';
  const eligibility = "Review Product snippet eligibility";
  const exemption = "Review Product snippet exemption";
  assert.deepEqual((await scan(missing)).issues, [
    { rule: eligibility, evidence: "Microdata · Sample widget: missing offers, review or aggregateRating" },
  ]);
  assert.deepEqual((await scan(missing, { productSnippetCheck: false })).issues, [
    { rule: exemption, evidence: "Microdata · Sample widget: missing offers, review or aggregateRating" },
  ]);
  const priced = `
    <article itemscope itemtype="http://schema.org/Product" itemref="details" id="widget">
      <div itemscope itemtype="https://schema.org/Thing">
        <meta itemprop="name" content="Unrelated item">
      </div>
    </article>
    <div id="details">
      <span itemprop="https://schema.org/name">Sample widget</span>
      <div itemprop="offers" itemscope itemtype="https://schema.org/Offer" itemref="pricing">
        <meta itemprop="priceCurrency" content="USD">
      </div>
    </div>
    <data id="pricing" itemprop="price" value="2.50">US$2.50</data>`;
  assert.deepEqual(await scan(priced), { issues: [], types: ["Offer", "Product", "Thing"] });
  const splitOffer = `
    <article itemscope itemtype="https://schema.org/Product">
      <span itemprop="name">Sample widget</span>
      <div itemprop="offers" itemscope itemtype="https://schema.org/Offer" itemid="#quote"></div>
    </article>`;
  const foreignPrice = `<div itemscope itemtype="https://other.example/vocab/Offer" itemid="#quote">
    <meta itemprop="price" content="2.50">
  </div>`;
  const missingPrice = [{ rule: eligibility, evidence: "Microdata · Sample widget: offers: price or priceSpecification.price must be a non-negative number" }];
  assert.deepEqual((await scan(splitOffer + foreignPrice)).issues, missingPrice);
  assert.deepEqual((await scan(splitOffer + foreignPrice.replace('itemprop="price"', 'itemprop="https://schema.org/price"'))).issues, []);
  assert.deepEqual((await scan(splitOffer + foreignPrice.replace('itemtype="https://other.example/vocab/Offer"', ''))).issues, missingPrice);
  const inheritedPrice = `
    <article itemscope itemtype="https://schema.org/Product">
      <span itemprop="name">Sample widget</span>
      <div itemprop="offers" itemscope itemtype="https://schema.org/Offer" itemref="spec"></div>
    </article>
    <div id="spec" itemprop="priceSpecification" itemscope>
      <data itemprop="price" value="2.50">US$2.50</data>
    </div>`;
  assert.deepEqual((await scan(inheritedPrice)).issues, []);
  assert.deepEqual((await scan(inheritedPrice.replace('id="spec" itemprop="priceSpecification" itemscope',
    'id="spec" itemprop="priceSpecification" itemscope itemtype="https://other.example/vocab/PriceSpecification"'))).issues, missingPrice);
  const linkedOffer = splitOffer.replace('<div itemprop="offers" itemscope itemtype="https://schema.org/Offer" itemid="#quote"></div>',
    '<link itemprop="offers" href="#quote">');
  const localOffer = foreignPrice.replace("https://other.example/vocab/Offer", "https://schema.org/Offer");
  assert.deepEqual((await scan(linkedOffer + localOffer)).issues, []);
  assert.deepEqual((await scan(linkedOffer.replace('href="#quote"', 'href="#elsewhere"') + localOffer)).issues, [
    { rule: eligibility, evidence: "Microdata · Sample widget: offers: expected Offer or AggregateOffer" },
  ]);
  assert.deepEqual((await scan(linkedOffer.replace('<link itemprop="offers" href="#quote">', '<meta itemprop="offers" content="#quote">') + localOffer)).issues, [
    { rule: eligibility, evidence: "Microdata · Sample widget: offers: expected an object" },
  ]);
  assert.deepEqual((await scan(`
    <section itemscope itemtype="https://schema.org/ProductGroup">
      <meta itemprop="name" content="Widget group">
      <meta itemprop="productGroupID" content="WIDGET">
      <link itemprop="hasVariant" href="#widget-blue">
    </section>
    <article itemscope itemtype="https://schema.org/Product" itemid="#widget-blue">
      <meta itemprop="name" content="Blue widget">
      <link itemprop="identifier" href="https://sample.example/id/widget-blue">
      <link itemprop="offers" href="#quote">
    </article>` + localOffer)).issues, []);
  assert.deepEqual((await scan(
    missing.replace("itemscope", 'itemscope itemid=" "') +
    priced.replace('itemscope itemtype="http://schema.org/Product"', 'itemscope itemid=" " itemtype="http://schema.org/Product"'),
  )).issues, [{ rule: eligibility, evidence: "Microdata · Sample widget: missing offers, review or aggregateRating" }]);
  assert.deepEqual((await scan(priced.replace(' value="2.50"', ''), { productSnippetCheck: false })).issues, [
    { rule: eligibility, evidence: "Microdata · Sample widget: offers: price must be a non-negative number" },
  ]);
  assert.deepEqual((await scan(priced, { configuredJsonLd: [{ "@type": "Product" }], outsideSitemap: true })).issues, [
    { rule: "Missing configured JSON-LD type", evidence: "Product" },
    { rule: "Review product sitemap inclusion", evidence: "Indexable Product with a self-referencing canonical outside the configured sitemap" },
  ]);
  assert.deepEqual((await scan(`
    <div itemscope itemtype="https://schema.org/CollectionPage">
      <div itemprop="about" itemscope itemtype="https://schema.org/Product"><span itemprop="name">Related widget</span></div>
    </div>`)).issues, []);
  assert.deepEqual((await scan(`
    <main itemscope itemtype="https://schema.org/ItemPage">
      <article itemprop="about" itemscope itemtype="https://schema.org/Product"><h1 itemprop="name">Sample widget</h1></article>
    </main>`)).issues, [
    { rule: eligibility, evidence: "Microdata · Sample widget: missing offers, review or aggregateRating" },
  ]);
});

test("audits RDFa Product snippets, including offers linked through resource identifiers", async () => {
  const { inspectTarget } = await import("@service/features/cms/seo-audit/inspect.ts");
  const url = "https://sample.example/widget";
  async function scan(body: string) {
    const result = await inspectTarget({ kind: "page", url, alternates: [] }, [], undefined, {
      request: async input => String(input).endsWith("/robots.txt")
        ? new Response(null, { status: 404 })
        : new Response(`<link rel="canonical" href="${url}">${body}`, { headers: { "content-type": "text/html" } }),
    });
    return {
      issues: result.issues.filter(finding => finding.rule === "Review Product snippet eligibility"),
      types: result.signals?.schemaTypes ?? [],
    };
  }
  assert.deepEqual(await scan(`
    <main vocab="https://schema.org/" typeof="Product">
      <h1 property="name">Sample widget</h1>
    </main>`), {
    issues: [{ rule: "Review Product snippet eligibility", evidence: "RDFa · Sample widget: missing offers, review or aggregateRating" }],
    types: ["Product"],
  });
  const linked = `
    <main prefix="s: https://schema.org/" typeof="s:Product">
      <h1 property="s:name">Sample widget</h1>
      <link rel="s:offers" href="#offer">
    </main>
    <aside prefix="s: https://schema.org/" about="#offer" typeof="s:Offer">
      <meta property="s:priceCurrency" content="USD">
      <meta property="s:price" content="4">
    </aside>`;
  assert.deepEqual(await scan(linked), { issues: [], types: ["Offer", "Product"] });
  assert.deepEqual(await scan(linked + `
    <template><div vocab="https://schema.org/" typeof="Product"><h2 property="name">Template widget</h2></div></template>`),
  { issues: [], types: ["Offer", "Product"] });
  assert.deepEqual((await scan(`
    <main vocab="https://schema.org/" about="#product" typeof="WebPage Product">
      <link property="mainEntity" href="#product">
      <h1 property="name">Sample widget</h1>
    </main>`)).issues, [
    { rule: "Review Product snippet eligibility", evidence: "RDFa · Sample widget: missing offers, review or aggregateRating" },
  ]);
  assert.deepEqual((await scan(linked.replace('<meta property="s:price" content="4">', ""))).issues, [
    { rule: "Review Product snippet eligibility", evidence: "RDFa · Sample widget: offers: price or priceSpecification.price must be a non-negative number" },
  ]);
  assert.deepEqual((await scan(`
    <div vocab="https://schema.org/" typeof="CollectionPage">
      <div property="about" typeof="Product"><span property="name">Related widget</span></div>
    </div>`)).issues, []);
  assert.deepEqual((await scan(`
    <main vocab="https://schema.org/" typeof="WebPage">
      <link property="about" href="#product">
      <article about="#product" typeof="Product"><h1 property="name">Sample widget</h1></article>
    </main>`)).issues, [
    { rule: "Review Product snippet eligibility", evidence: "RDFa · Sample widget: missing offers, review or aggregateRating" },
  ]);
  assert.deepEqual(await scan(`
    <main vocab="https://schema.org/" typeof="Product">
      <h1 property="name">Sample widget</h1>
      <div property="offers" typeof="Offer" inlist><meta property="price" content="4"></div>
    </main>`), { issues: [], types: ["Offer", "Product"] });
  const related = `
    <aside vocab="https://schema.org/" about="#related" typeof="Product">
      <span property="name">Related widget</span>
      <link property="isRelatedTo" href="#product">
    </aside>`;
  const primary = `
    <main vocab="https://schema.org/" about="#product" typeof="Product">
      <h1 property="name">Sample widget</h1>
      <link property="mainEntityOfPage" href="/widget">
      <link property="isRelatedTo" href="#related">
    </main>`;
  const primaryFinding = [{ rule: "Review Product snippet eligibility", evidence: "RDFa · Sample widget: missing offers, review or aggregateRating" }];
  assert.deepEqual((await scan(primary + related)).issues, primaryFinding);
  assert.deepEqual((await scan(primary.replace('about="#product"', 'about="/widget"')
    .replace('<link property="mainEntityOfPage" href="/widget">', '') + related.replace('href="#product"', 'href="/widget"'))).issues, primaryFinding);
  assert.deepEqual((await scan(primary.replace('href="/widget"', 'href="/other-widget"') + related)).issues, []);
  assert.deepEqual((await scan(primary.replace('href="/widget"', 'href="#current-page"') + related + `
    <div vocab="https://schema.org/" about="#current-page" typeof="WebPage">
      <link property="url" href="/widget">
    </div>`)).issues, primaryFinding);
  const explicitList = `
    <main vocab="https://schema.org/" prefix="r: http://www.w3.org/1999/02/22-rdf-syntax-ns#" typeof="Product">
      <h1 property="name">Sample widget</h1>
      <link property="offers" href="#row">
      <div about="#row">
        <link property="r:first" href="#quote">
        <link property="r:rest" href="http://www.w3.org/1999/02/22-rdf-syntax-ns#nil">
      </div>
      <div about="#quote" typeof="Offer"><meta property="price" content="4"></div>
    </main>`;
  assert.deepEqual((await scan(explicitList)).issues, []);
  const first = '<link property="r:first" href="#quote">';
  const rest = '<link property="r:rest" href="http://www.w3.org/1999/02/22-rdf-syntax-ns#nil">';
  assert.deepEqual((await scan(explicitList.replace(first, first + first))).issues, []);
  for (const [entry, conflict] of [
    [first, '<link property="r:first" href="#unpriced">'],
    [rest, '<link property="r:rest" href="#other-list-row">'],
  ]) {
    assert.deepEqual((await scan(explicitList.replace(entry, conflict + entry))).issues, [
      { rule: "Review Product snippet eligibility", evidence: "RDFa · Sample widget: offers: expected Offer or AggregateOffer" },
    ]);
  }
  const relationType = `<main about="#widget">
    <link rel="rdf:type" href="https://schema.org/Product">
    <meta property="https://schema.org/name" content="Sample widget">
  </main>`;
  assert.deepEqual((await scan(relationType)).issues, primaryFinding);
  assert.deepEqual((await scan(relationType.replace('<main about="#widget">', '<main about="#widget" xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#">')
    .replace('rel="rdf:type"', 'property="r:type"'))).issues, primaryFinding);
});

test("the MySQL adapter translates the report queries for follow-link arrays", async t => {
  const { translateSqliteSubsetSqlForMysql } = await import("@platform/database/mysql-subset-sql.ts");
  const { latestRuleReport } = await import("@service/features/cms/seo-audit/report.ts");
  const checked: string[] = [];
  const sqlite = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => sqlite.close());
  sqlite.execute(renderSqlSchema(cmsTables));
  await sqlite.prepare("insert into cms_seo_audit_runs (id,state,started_at,total) values (?,?,?,?)")
    .bind("sample", "complete", new Date().toISOString(), 0).run();
  const db = testDouble<typeof sqlite>({
    prepare(sql) {
      const translated = translateSqliteSubsetSqlForMysql(sql);
      if (sql.includes("$.followLinks")) {
        assert.doesNotMatch(translated, /\bjson_each\s*\(/i);
        assert.match(translated, /json_table\(/i);
        checked.push(sql);
      }
      return sqlite.prepare(sql);
    },
  });
  await auditOverview(db);
  await latestRuleReport(db, 1, "Review single incoming link");
  assert.equal(checked.length, 3);
});
