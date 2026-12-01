import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Cache } from "@platform/cache/contracts.ts";
import { documentGenerationKey, documentLocaleHeader, documentTranslationGenerationHeader, htmlDocumentGenerationKey, htmlDocumentPathGenerationKey, localeRoutingCacheGenerationKey, pageDocumentPathGenerationKey, publicHostCacheKey, translationLocaleGenerationKey, warmDocumentCacheHeader } from "@platform/http/cache-control.ts";
import { registerServiceAppContext } from "@platform/service/context-port.ts";
import { runWithWorkersEnvironment } from "@platform/service/host.ts";
import { readQueryMemo } from "@platform/service/query-memo.ts";
import { issueEditorTicket, verifyEditorTicket } from "../../../packages/service/features/cms/theme/service.ts";
import pageRoute from "../../../packages/service/features/cms/page/route.ts";
import themeRoute from "../../../packages/service/features/cms/theme/route.ts";
import { acceptDocumentCache, applyDocumentVisitorCookies, clearRefusedVisitor, documentCacheAllowsReferer, documentCacheConsentVary, documentCacheHeaders, documentCacheKey, documentCachePaths, documentCacheStoreVaries, documentCacheTtl, documentCacheVary, documentConsentVaryHeader, preferredDocumentEncoding, readDocumentCache, readDocumentCacheState, refererCachedDocument, refererHost, refusedVisitorSetCookie, responseVariesByVisitor, revalidateDocumentSnapshot, shouldReadDocumentCache, storeDocumentCache, streamDocumentCache, visitorStateFromBytes } from "../../../packages/platform/theme/document-cache.ts";
import { claimDocumentRender } from "../../../packages/platform/theme/document-render.ts";
import { DocumentArchiveDurableObject } from "../../../packages/platform/theme/document-archive.ts";
import { prepareDocumentArchive } from "../../../packages/platform/theme/document-archive-preparation.ts";
import { readPublicDocumentCapture, withPublicDocumentCapture } from "../../../packages/platform/theme/document-capture.ts";
import { resolveDocumentVisitor } from "../../../packages/platform/theme/visitor-place.ts";
import { extractHtmlFragment, publicFragmentName } from "../../../packages/platform/theme/fragment.ts";
import { readFileSync } from "node:fs";
import { adaptPublicPayload } from "../../../packages/platform/theme/adapt.ts";
import { mockDocument, mockPage, mockPageDocument } from "@sitenera/demo/mock";
import { finishLocalizedDocument, publicPageReferer, queryPublicEntries, readPublicPage, setThemeRequestRuntime, trackLocalizedDocument } from "../../../packages/platform/theme/call.ts";
import { mayReadDocumentCache, onRequest as cacheDocuments } from "../../../packages/platform/theme/middleware.ts";
import { applyDocumentHeaders, pageHtmlVaries } from "../../../packages/platform/theme/headers.ts";
import { sitemapXml } from "../../../packages/platform/theme/documents.ts";
import { cmsEmbedFrameStyle, cmsEmbedGroup, cmsEmbedHeight, richTextHtml, youtubePlaybackUrl } from "../../../packages/platform/theme/ui/rich-text.ts";
import type { ErrorPayload, PagePayload } from "../../../packages/platform/theme/payload.ts";
import { analyticsConsentCookie, analyticsConsentRecord, analyticsConsentRefused } from "../../../packages/service/features/analytics/consent.ts";
import { analyticsCollectAllowed } from "../../../packages/service/features/analytics/gate.ts";
import { consentVisit, consentVisitMode, type ConsentPlace } from "../../../packages/service/features/cms/consent/service.ts";
import { analyticsCountry, normalizeAnalyticsRegion } from "../../../packages/service/features/analytics/place.ts";
import { analyticsConsentCookieName, visitorAnalyticsAllowed, visitorAnalyticsChoice } from "../../../packages/platform/theme/analytics-client.ts";
import { consentButtonDecision } from "../../../packages/platform/theme/consent/choice.client.ts";
import { documentRootAttributes } from "../../../packages/platform/theme/document-root.ts";
import { readConsentBanner } from "../../../packages/platform/theme/consent/contract.ts";
import { cmsConsentClient } from "../../../packages/platform/theme/consent-mode.ts";
import { resolveDocumentInjections } from "../../../packages/platform/theme/document-injections.ts";
import { adoptQueryRefs, consentBar, consentCacheToken, consentChoice, consentChoiceValue, displayDate, entryHref, currentEntry, findAsset, findEntry, moduleReferenceIds, grantedConsent, listItems, localeHref, publicHref, visitorConsentCookie, visitorPlaceFromGeo } from "../../../packages/platform/theme/refs.ts";
import { createRequestCookies } from "../../../packages/service/common/route/cookie.ts";
import { compatibleThemeContent, readCompatibleRequest } from "../../../packages/platform/theme/compatible.ts";
import { defineCompatible } from "../../../packages/platform/theme/define.ts";
import { linkImageAlt, openHref } from "../../../packages/platform/theme/ui/link.ts";
import { previewTicketField } from "../../../packages/platform/theme/preview-ticket.ts";
import { assetField, fileSizeLabel, fileTypeLabel, imageField, imageSize, mediaAddress, presentedAlt } from "../../../packages/platform/theme/ui/media.ts";
import { pageSeoHead, seoHead } from "../../../packages/platform/theme/seo.ts";
import { applySettingBinds } from "../../../packages/platform/theme/setting-bind.ts";
import { useLayout, useSection, useTemplate } from "../../../packages/platform/theme/use.ts";
import { pageSlot, slotInstances } from "../../../packages/platform/theme/slots.ts";
import { renderSeoTemplateValue } from "../../../packages/service/features/cms/contract/template.ts";
import { templateRendersLayoutSlots } from "../../../packages/platform/theme/manifest.ts";
import { resolveThemeTemplateKey } from "../../../packages/platform/theme/theme-files.ts";
import { renderPayload } from "../../../packages/platform/theme/visitor.ts";
import { redirectForVisitorPath, visitorRequestPath, visitorSlashRedirect } from "../../../packages/platform/theme/visitor-path.ts";
import themeManifest from "../../../packages/theme-lite/manifest.ts";
import { defineSiteManifest, moduleKeyPattern } from "../../../packages/platform/theme/manifest.ts";

function decided<T extends { consent?: unknown }>(payload: T, place?: ConsentPlace) {
  const version = Number((payload.consent as { version?: number } | null | undefined)?.version);
  const book = Number.isInteger(version) && version > 0 ? version : 0;
  return { ...payload, consentVisit: consentVisit(place, book) };
}

test("article structured data uses the date and author configured in the SEO recipe", () => {
  const base = mockPage({ moduleKey: "article", entry: { id: "post", fields: {} }, seo: { jsonLd: [{ "@type": "Article", datePublished: "{{ entry.fields.published_date | default: entry.createdAt | iso_date }}", author: { "@type": "Organization", name: "Example publisher" } }] } });
  const payload = { ...base, entry: { ...base.entry, createdAt: "2026-11-06T02:30:00.000Z" } };
  const result = JSON.parse(seoHead(payload).jsonLd[0]!);
  assert.equal(result.datePublished, "2026-11-06T02:30:00.000Z");
  assert.deepEqual(result.author, { "@type": "Organization", name: "Example publisher" });
  const explicit = { ...payload, entry: { ...payload.entry, fields: { published_date: "2026-11-08" } } };
  assert.equal(JSON.parse(seoHead(explicit).jsonLd[0]!).datePublished, "2026-11-08");
  const missing = { ...payload, entry: { ...payload.entry, createdAt: undefined } };
  assert.equal(JSON.parse(seoHead(missing).jsonLd[0]!).datePublished, undefined);
});

test("public page route matches its module key", () => {
  assert.equal(pageRoute.key, "cms-page");
  assert.equal(pageRoute.routes[0]?.mate.name, "public.cms-page.get");
  assert.equal(pageRoute.routes[0]?.mate.path, "/public/cms-page/get");
});

test("public entry links use the declared module and current page fields", () => {
  const ids = moduleReferenceIds(["same", { id: "same" }, { id: "same", reference: "module.other" }, { id: "chosen", reference: "module.page" }], "page");
  assert.deepEqual(ids, ["chosen"]);
  const payload = { refs: { module: { other: [{ id: "same", moduleKey: "other" }], page: [{ id: "same", moduleKey: "page", fields: { title: "summary" } }] } },
    module: { key: "page" }, entry: { id: "same", fields: { title: "\u8bd1\u6587" } }, route: { path: "/page" } } as unknown as PagePayload;
  assert.equal(findEntry(payload, "same", "missing"), undefined);
  assert.equal(findEntry(payload, "same", "page")?.moduleKey, "page");
  assert.equal(currentEntry(payload).fields.title, "\u8bd1\u6587");
  assert.equal(entryHref({ id: "same" }), "");
});

test("reference indexes see query additions and keep the first match in each bucket", () => {
  const payload = {
    refs: {
      module: { article: [
        { id: "existing", moduleKey: "article", path: "/first" },
        { id: "existing", moduleKey: "article", path: "/duplicate" },
      ] },
      asset: {
        image: [{ id: "existing", url: "/first.png" }, { id: "existing", url: "/duplicate.png" }],
        link: [{ id: "existing", url: "https://example.com/" }],
      },
    },
  } as unknown as PagePayload;
  const image = (id: string) => findAsset(payload, { reference: "asset.image", id });
  assert.equal(findEntry(payload, "existing", "article")?.path, "/first");
  assert.equal(findEntry(payload, "added", "article"), undefined);
  assert.equal(image("existing")?.url, "/first.png");
  assert.equal(image("added"), undefined);
  assert.equal(findAsset(payload, { reference: "asset.link", id: "existing" })?.url, "https://example.com/");
  adoptQueryRefs(payload, {
    module: { article: [{ id: "added", moduleKey: "article", path: "/added" }] },
    asset: { image: [{ id: "existing", url: "/replacement.png" }, { id: "added", url: "/added.png" }] },
  });
  assert.equal(findEntry(payload, "added", "article")?.path, "/added");
  assert.equal(findEntry(payload, "existing", "article")?.path, "/first");
  assert.equal(image("existing")?.url, "/first.png");
  assert.equal(image("added")?.url, "/added.png");
});

test("visitor slash redirect happens before the public page", () => {
  const home = visitorSlashRedirect(new Request("http://blog.example/"));
  assert.equal(home, undefined);
  const collapsedRoot = redirectForVisitorPath("///", "");
  assert.ok(collapsedRoot);
  assert.equal(collapsedRoot.status, 301);
  assert.equal(collapsedRoot.headers.get("location"), "/");
  const slashed = redirectForVisitorPath("/zh-cn/", "?utm=1");
  assert.ok(slashed);
  assert.equal(slashed.status, 301);
  assert.equal(slashed.headers.get("location"), "/zh-cn?utm=1");
  assert.equal(slashed.headers.get("x-cms-document-cache"), "no-store");
  assert.equal(slashed.headers.get("cache-control"), "no-store");
  const doubled = redirectForVisitorPath("//about.txt", "");
  assert.ok(doubled);
  assert.equal(doubled.headers.get("location"), "/about.txt");
  assert.equal(doubled.headers.get("x-cms-document-cache"), "public");
  assert.equal(doubled.headers.get("vary"), "Referer");
  const both = redirectForVisitorPath("/zh-cn//about.txt", "");
  assert.ok(both);
  assert.equal(both.headers.get("location"), "/zh-cn/about.txt");
  const doubledRequest = new Request("http://blog.example/zh-cn//about.txt");
  assert.equal(visitorRequestPath(doubledRequest), "/zh-cn//about.txt");
  assert.notEqual(documentCacheKey("blog.example", visitorRequestPath(doubledRequest)), documentCacheKey("blog.example", "/zh-cn/about.txt"));
  const fromRequest = visitorSlashRedirect(new Request("http://blog.example/guides/"));
  assert.ok(fromRequest);
  assert.equal(fromRequest.status, 301);
  assert.equal(fromRequest.headers.get("location"), "/guides");
  const cased = redirectForVisitorPath("/EN-US/About/", "?q=1");
  assert.ok(cased);
  assert.equal(cased.status, 301);
  assert.equal(cased.headers.get("location"), "/en-us/about?q=1");
  assert.equal(cased.headers.get("x-cms-document-cache"), "no-store");
  assert.equal(redirectForVisitorPath("/zh-cn/about", ""), undefined);
  const escaped = redirectForVisitorPath("/\\evil.com/", "");
  assert.ok(escaped);
  assert.equal(escaped.status, 400);
  assert.equal(escaped.headers.get("location"), null);
});

test("switzerland uses the already-on description and keeps a reject control", () => {
  const page = {
    kind: "page",
    locale: { code: "en" },
    consent: { version: 2 },
  } as PagePayload;
  const messages = {
    description: "With your consent, we may also use analytics.",
    descriptionOptOut: "Analytics cookies stay on until you reject them.",
    acceptAll: "Accept",
    rejectOptional: "",
  };
  const swiss = readConsentBanner(decided(page, { country: "CH" }), { pathname: "/", messages });
  assert.equal(swiss?.description, "Analytics cookies stay on until you reject them.");
  assert.equal(swiss?.reject, "Decline Cookies");
  const germany = readConsentBanner(decided(page, { country: "DE" }), { pathname: "/", messages });
  assert.equal(germany?.description, "With your consent, we may also use analytics.");
  assert.equal(germany?.reject, "");
  const bare = { description: "", descriptionOptOut: "", rejectOptional: "" };
  assert.equal(readConsentBanner(decided(page, { country: "CH" }), { pathname: "/", messages: bare })?.reject, "Decline Cookies");
  assert.equal(readConsentBanner(decided(page, { country: "DE" }), { pathname: "/", messages: bare }), undefined);
});

test("a ticketed public page still shows the consent banner", () => {
  const page = {
    kind: "page",
    locale: { code: "en" },
    consent: { version: 2 },
    preview: true,
  } as PagePayload;
  const messages = {
    description: "With your consent, we may also use analytics.",
    acceptAll: "Accept",
    rejectOptional: "Reject",
  };
  const live = readConsentBanner(decided(page, { country: "DE" }), { pathname: "/", messages });
  assert.equal(live?.description, "With your consent, we may also use analytics.");
  assert.equal(readConsentBanner(decided(page, { country: "DE" }), { pathname: "/_preview_", messages }), undefined);
  assert.equal(readConsentBanner(decided(page, { country: "US" }), { pathname: "/_preview_", messages, decorate: true })?.description, messages.description);
  assert.equal(readConsentBanner(decided(page, { country: "US" }), { pathname: "/", messages, decorate: true })?.maxAgeDays, 0);
});

test("a cached document clears the visitor cookie after the current refusal", async () => {
  const refused = encodeURIComponent(JSON.stringify(analyticsConsentRecord(2, false)));
  const request = new Request("https://example.test/", { headers: { cookie: `${analyticsConsentCookieName}=${refused}` } });
  const cached = new Response('<html data-consent-version="2"></html>', { status: 200, headers: { "content-type": "text/html" } });
  const cleared = await clearRefusedVisitor(request, cached);
  assert.match(cleared.headers.get("set-cookie") ?? "", /^wu_a=; Path=\/; Max-Age=0;/);
  assert.equal(await cleared.text(), '<html data-consent-version="2"></html>');
  const granted = new Request("https://example.test/", {
    headers: { cookie: `${analyticsConsentCookieName}=${encodeURIComponent(JSON.stringify(analyticsConsentRecord(2, true)))}` },
  });
  const kept = await clearRefusedVisitor(granted, new Response('<html data-consent-version="2"></html>'));
  assert.equal(kept.headers.get("set-cookie"), null);
  const open = await clearRefusedVisitor(new Request("https://example.test/"), new Response('<html data-analytics-enabled="1" data-analytics-consent="exempt" data-consent-version="2"></html>'));
  assert.match(decodeURIComponent(open.headers.get("set-cookie")?.split(";", 1)[0]?.slice("wu_a=".length) ?? ""), /^[0-9a-f-]{36}\.\d{4}-\d{2}-\d{2}T/i);
  assert.match(open.headers.get("set-cookie") ?? "", /Max-Age=34560000; HttpOnly; SameSite=Lax$/);
  const known = "11111111-1111-4111-8111-111111111111.1";
  const keptId = await clearRefusedVisitor(new Request("https://example.test/", { headers: { cookie: `wu_a=${known}` } }), new Response('<html data-analytics-enabled="1" data-analytics-consent="exempt" data-consent-version="2"></html>'));
  assert.equal(keptId.headers.get("set-cookie"), null);
  const prior = await clearRefusedVisitor(new Request("https://example.test/"), new Response('<html data-analytics-enabled="1" data-analytics-consent="required" data-consent-version="2"></html>'));
  assert.match(prior.headers.get("set-cookie") ?? "", /^wu_a=; Path=\/; Max-Age=0;/);
  const disabled = await clearRefusedVisitor(new Request("https://example.test/"), new Response('<html data-analytics-enabled="0" data-consent-version="2"></html>'));
  assert.equal(disabled.headers.get("set-cookie"), null);
});

test("document visitor metadata lets published HTML retain request-time cookies without reading the body", async () => {
  const html = '<html data-analytics-enabled="1" data-analytics-consent="exempt" data-consent-version="2"></html>';
  const bytes = new TextEncoder().encode(html);
  const state = visitorStateFromBytes(bytes);
  const source = new Response(bytes);
  const request = new Request("https://example.test/");
  const visit = applyDocumentVisitorCookies(request, source, state, true);
  assert.equal(source.bodyUsed, false);
  assert.match(visit.headers.get("set-cookie") ?? "", /^wu_a=.+; Path=\/; Max-Age=34560000; HttpOnly; SameSite=Lax; Secure$/);
  assert.equal(await visit.text(), html);

  const head = applyDocumentVisitorCookies(request, new Response(null), visitorStateFromBytes(new TextEncoder().encode(
    html.replace('data-analytics-consent="exempt"', 'data-analytics-consent="required"'),
  )), true);
  assert.match(head.headers.get("set-cookie") ?? "", /^wu_a=; Path=\/; Max-Age=0;/);
  assert.equal(head.body, null);
});

test("scoped document delivery leaves identity issuance to analytics and still clears refused cookies", async () => {
  const url = "https://example.test/";
  const html = '<html data-analytics-enabled="1" data-analytics-consent="exempt" data-consent-version="2"></html>';
  const open = await clearRefusedVisitor(new Request(url), new Response(html), true, true);
  assert.deepEqual(open.headers.getSetCookie(), []);
  assert.equal(await open.text(), html);

  const refused = analyticsConsentCookie(2, false);
  const request = new Request(url, { headers: { cookie: `${analyticsConsentCookieName}=${refused}; wu_a=legacy` } });
  const response = await clearRefusedVisitor(request, new Response(html), true, true);
  const cleared = response.headers.getSetCookie();
  assert.equal(cleared.length, 2);
  assert.match(cleared[0]!, /^wu_a=; Path=\/; Max-Age=0;/);
  assert.match(cleared[1]!, /^wu_a_public=; Path=\/_\/public; Max-Age=0;/);
});

test("a translation fallback during HTML streaming disables document caching", async () => {
  const locals = {};
  const payload = { site: { defaultLocale: "en" }, locale: { code: "ja-jp" } } as PagePayload;
  trackLocalizedDocument(locals, payload);
  setThemeRequestRuntime(locals, {
    async handle() {
      return { status: 200, result: { type: "json", data: { translationComplete: false } } };
    },
  });
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await queryPublicEntries(locals, { locale: "ja-jp" }, payload);
      controller.enqueue(new TextEncoder().encode("Source title"));
      controller.close();
    },
  }, { highWaterMark: 0 });
  const response = await finishLocalizedDocument(locals, new Response(stream, { headers: {
    "x-cms-document-cache": "public",
    "cloudflare-cdn-cache-control": "public, max-age=300",
  } }));
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-cms-document-cache"), "no-store");
  assert.equal(response.headers.get("cloudflare-cdn-cache-control"), null);
  assert.equal(await response.text(), "Source title");
});

for (const deployment of ["Node", "Worker"]) test(`${deployment} streams private localized documents before deciding whether to publish a snapshot`, { timeout: 5_000 }, async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "sitenera-private-localized-"));
  const previousEnvironment = new Map(["CACHE_DIR", "CACHE_REDIS_URL", "SERVICE_DEPLOYMENT"].map(key => [key, process.env[key]]));
  process.env.CACHE_DIR = cacheDir;
  delete process.env.CACHE_REDIS_URL;
  process.env.SERVICE_DEPLOYMENT = "standalone";
  registerServiceAppContext(host => ({
    configuration: { allowedOrigins: [] },
    platform: host,
    async geo() { return { async resolve() { return {}; } }; },
  }));
  const encoder = new TextEncoder();
  const values = new Map<string, string>();
  const workerEnvironment = { NODE_ENV: "production", SERVICE_CACHE: {
    async get(keys: string | string[]) {
      return Array.isArray(keys) ? new Map(keys.map(key => [key, values.get(key) ?? null])) : values.get(keys) ?? null;
    },
    async put(key: string, value: string) { values.set(key, value); },
    async delete(key: string) { values.delete(key); },
  } };
  try {
    for (const result of ["complete", "incomplete", "failed", "uncached"]) {
      const url = new URL(`https://streaming.example/ja-jp/${result}`);
      if (result === "uncached") url.searchParams.set("measure", "page");
      const request = new Request(url);
      const locals = deployment === "Worker" ? { env: workerEnvironment } : {};
      const payload = { site: { defaultLocale: "en" }, locale: { code: "ja-jp" } } as PagePayload;
      const finish = Promise.withResolvers<void>();
      const context = { request, url, locals } as Parameters<typeof cacheDocuments>[0];
      const response = await cacheDocuments(context, async () => {
        trackLocalizedDocument(locals, payload);
        setThemeRequestRuntime(locals, {
          async handle() {
            await finish.promise;
            if (result === "failed") return { status: 503 };
            return { status: 200, result: { type: "json", data: { translationComplete: result === "complete" } } };
          },
        });
        let began = false;
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (!began) {
              began = true;
              controller.enqueue(encoder.encode("<html>"));
              return;
            }
            await queryPublicEntries(locals, { locale: "ja-jp" }, { ...payload });
            controller.enqueue(encoder.encode("</html>"));
            controller.close();
          },
        }, { highWaterMark: 0 });
        return new Response(body, { headers: {
          "cache-control": "private, no-cache",
          "cache-tag": "cms:site:streaming",
          "content-type": "text/html",
          vary: "cookie",
          "x-cms-document-cache": "public",
          "x-cms-consent-mode": "opt-in",
          [documentLocaleHeader]: "ja-jp",
          [documentTranslationGenerationHeader]: "",
        } });
      });
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("cache-tag"), null);
      const reader = response.body!.getReader();
      assert.deepEqual((await reader.read()).value, encoder.encode("<html>"));
      const { exact } = documentCachePaths(url.pathname, "");
      const readSnapshot = () => readDocumentCache(locals, url.hostname, exact, "opt-in|", url.origin);
      assert.equal(await readSnapshot(), undefined);
      finish.resolve();
      assert.deepEqual((await reader.read()).value, encoder.encode("</html>"));
      assert.equal((await reader.read()).done, true);
      const cached = await readSnapshot();
      assert.equal(cached?.headers.get("cache-control"), result === "complete" ? "private, no-cache" : undefined);
      if (cached) assert.equal(await cached.text(), "<html></html>");
    }
  } finally {
    for (const [key, value] of previousEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("document cache skips keys the cache driver rejects", async () => {
  const path = `/${"a".repeat(1100)}`;
  assert.equal(await readDocumentCache({}, "blog.example", path, "||all.1"), undefined);
  await storeDocumentCache({}, "blog.example", path, new Response("page"), "||all.1");
  const mismatched = await renderPayload(new Request("https://blog.example/", { headers: { cookie: "cms-consent=all.9" } }), {}, {
    kind: "page",
    status: 200,
    cache: { mode: "public", tags: [] },
    consent: { enabled: true, version: 2 },
  } as never);
  assert.ok(!(mismatched instanceof Response));
  assert.equal(mismatched.headers.get("vary"), "cookie, cf-ipcountry, cf-region-code");
  assert.equal(mismatched.headers.get(documentConsentVaryHeader), ".");
  const matched = await renderPayload(new Request("https://blog.example/", { headers: { cookie: "cms-consent=custom.2.marketing+analytics" } }), {}, {
    kind: "page",
    status: 200,
    cache: { mode: "public", tags: [] },
    consent: { enabled: true, version: 2, display: { mode: "always" } },
  } as never);
  assert.ok(!(matched instanceof Response));
  assert.equal(matched.headers.get(documentConsentVaryHeader), "custom.2.analytics+marketing");
  const tracked = await renderPayload(new Request("https://blog.example/"), {}, {
    kind: "page",
    status: 200,
    cache: { mode: "public", tags: [] },
    consent: { enabled: false },
    analytics: { enabled: true, consent: "exempt" },
  } as never);
  assert.ok(!(tracked instanceof Response));
  assert.equal(tracked.headers.get("vary"), "cookie, cf-ipcountry, cf-region-code");
  assert.equal(tracked.headers.get("cache-control"), "private, no-cache");
});

test("streams document bytes before cache publication and waits to end the body", async () => {
  const flight = claimDocumentRender("blog.example/stream");
  assert.ok(flight?.finish);
  const follower = claimDocumentRender("blog.example/stream");
  assert.ok(follower?.wait);
  const otherVariant = claimDocumentRender("blog.example/stream different-consent");
  assert.ok(otherVariant?.finish);
  otherVariant.finish();
  const writer = Promise.withResolvers<void>();
  const reachedCache = Promise.withResolvers<Uint8Array>();
  const response = streamDocumentCache(new Response("page", { headers: { "content-length": "4" } }), async bytes => {
    reachedCache.resolve(bytes);
    await writer.promise;
  }, flight.finish);
  assert.equal(response.headers.get("content-length"), null);
  const reader = response.body!.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), "page");
  assert.equal(new TextDecoder().decode(await reachedCache.promise), "page");
  let ended = false;
  let published = false;
  const ready = follower.wait.then(() => { published = true; });
  const final = reader.read().then(result => {
    ended = true;
    return result;
  });
  await Promise.resolve();
  assert.equal(ended, false);
  assert.equal(published, false);
  writer.resolve();
  await ready;
  assert.equal((await final).done, true);
  const next = claimDocumentRender("blog.example/stream");
  assert.ok(next?.finish);
  next.finish();
});

test("streams Worker HTML before consent and edge cache writes complete", { timeout: 5_000 }, async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "caches");
  const writing = Promise.withResolvers<void>();
  const written = Promise.withResolvers<void>();
  const writingConsent = Promise.withResolvers<void>();
  const consentWritten = Promise.withResolvers<void>();
  Object.defineProperty(globalThis, "caches", { configurable: true, value: {
    async open() {
      return {
        async match() { return undefined; },
        async put(_request: Request, response: Response) {
          writing.resolve();
          await written.promise;
          await response.text();
        },
      };
    },
  } });
  registerServiceAppContext(host => ({
    configuration: { allowedOrigins: [] },
    platform: host,
    async geo() { return { async resolve() { return {}; } }; },
  }));
  try {
    const url = new URL("https://streaming.example/ja-jp");
    const locals = { env: {
      NODE_ENV: "production",
      CLOUDFLARE_DOCUMENT_EDGE_HOSTS: url.host,
      SERVICE_CACHE: {
        async get(keys: string | string[]) { return Array.isArray(keys) ? new Map() : null; },
        async put(key: string) {
          if (!key.startsWith("consent-mode:")) return;
          writingConsent.resolve();
          await consentWritten.promise;
        },
        async delete() {},
      },
    } };
    const context = { request: new Request(url), url, locals } as Parameters<typeof cacheDocuments>[0];
    const response = await cacheDocuments(context, () => Promise.resolve(new Response("<html>page</html>", { headers: {
      "cache-control": "private, no-cache", "cache-tag": "cms:site:streaming", "content-type": "text/html",
      "x-cms-document-cache": "public", "x-cms-consent-mode": "opt-in",
    } })));
    assert.equal(response.headers.get("x-sitenera-edge-cache"), "MISS");
    const reader = response.body!.getReader();
    assert.equal(new TextDecoder().decode((await reader.read()).value), "<html>page</html>");
    await writingConsent.promise;
    consentWritten.resolve();
    await writing.promise;
    let closed = false;
    const last = reader.read().then(result => { closed = true; return result; });
    await Promise.resolve();
    assert.equal(closed, false);
    written.resolve();
    assert.equal((await last).done, true);
  } finally {
    consentWritten.resolve();
    written.resolve();
    if (previous) Object.defineProperty(globalThis, "caches", previous);
    else Reflect.deleteProperty(globalThis, "caches");
  }
});

test("refills the Worker edge asynchronously for visitors and waits for explicit warm-up", { timeout: 5_000 }, async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "caches");
  const edge = new Map<string, Response>();
  let refill: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  let refillStarted: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  Object.defineProperty(globalThis, "caches", { configurable: true, value: {
    async open() {
      return {
        async match(request: Request) { return edge.get(request.url)?.clone(); },
        async put(request: Request, response: Response) {
          refillStarted?.resolve();
          await refill?.promise;
          edge.set(request.url, response);
        },
      };
    },
  } });
  try {
    const url = new URL("https://refill.example/ja-jp");
    const values = new Map<string, string>();
    const env = { NODE_ENV: "production", CLOUDFLARE_DOCUMENT_EDGE_HOSTS: url.host, SERVICE_CACHE: {
      async get(keys: string | string[]) {
        return Array.isArray(keys) ? new Map(keys.map(key => [key, values.get(key) ?? null])) : values.get(keys) ?? null;
      },
      async put(key: string, value: string) { values.set(key, value); },
      async delete(key: string) { values.delete(key); },
    } };
    const locals = { env };
    const exact = documentCachePaths(url.pathname, "").exact;
    await storeDocumentCache(locals, url.host, exact, new Response("<html>Japanese</html>", { headers: {
      "cache-control": "private, no-cache", "cache-tag": "cms:site:refill", "content-type": "text/html",
    } }), "", url.origin);
    edge.clear();
    const pending: Promise<unknown>[] = [];
    const fetch = (warm = false) => runWithWorkersEnvironment(env, () => cacheDocuments({
      request: new Request(url, { headers: warm ? { [warmDocumentCacheHeader]: "probe" } : {} }), url, locals,
    } as Parameters<typeof cacheDocuments>[0], async () => { throw new Error("HTML should be cached"); }), task => { pending.push(task); });

    refill = Promise.withResolvers<void>();
    const visitor = await fetch();
    assert.equal(await visitor.text(), "<html>Japanese</html>");
    assert.equal(visitor.headers.get("x-sitenera-edge-cache"), "MISS");
    assert.equal(pending.length, 1);
    assert.equal(edge.size, 0);
    refill.resolve();
    await pending[0];
    assert.equal((await fetch()).headers.get("x-sitenera-edge-cache"), "HIT");

    edge.clear();
    refill = Promise.withResolvers<void>();
    refillStarted = Promise.withResolvers<void>();
    let replied = false;
    const warming = fetch(true).then(response => { replied = true; return response; });
    await refillStarted.promise;
    assert.equal(replied, false);
    assert.equal(pending.length, 1);
    refill.resolve();
    const warmed = await warming;
    assert.equal(warmed.status, 204);
    assert.equal(warmed.headers.get(warmDocumentCacheHeader), "hit");
    assert.equal(edge.size, 1);
  } finally {
    refill?.resolve();
    if (previous) Object.defineProperty(globalThis, "caches", previous);
    else Reflect.deleteProperty(globalThis, "caches");
  }
});

test("streams oversized and cancelled documents without caching a partial body", async () => {
  let stores = 0;
  let settled = 0;
  const store = async () => { stores += 1; };
  const finish = () => { settled += 1; };
  const bytes = new Uint8Array(1_048_577);
  assert.equal((await streamDocumentCache(new Response(bytes), store, finish).arrayBuffer()).byteLength, bytes.length);

  let cancellation: unknown;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(Uint8Array.of(1)); },
    cancel(reason) { cancellation = reason; },
  });
  const reader = streamDocumentCache(new Response(body), store, finish).body!.getReader();
  assert.deepEqual((await reader.read()).value, Uint8Array.of(1));
  await reader.cancel("visitor disconnected");
  assert.equal(cancellation, "visitor disconnected");
  assert.equal(stores, 0);
  assert.equal(settled, 2);
});

test("slow document renders release followers without affecting a replacement", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = claimDocumentRender("blog.example/slow");
  const follower = claimDocumentRender("blog.example/slow");
  assert.ok(first?.finish && follower?.wait);
  t.mock.timers.tick(5_000);
  await follower.wait;
  const replacement = claimDocumentRender("blog.example/slow");
  assert.ok(replacement?.finish);
  first.finish();
  const nextFollower = claimDocumentRender("blog.example/slow");
  assert.ok(nextFollower?.wait);
  replacement.finish();
  await nextFollower.wait;
});

test("document snapshots preserve the stored base64 format and round-trip arbitrary bytes", async () => {
  const values = new Map<string, string>();
  const locals = { env: { SERVICE_CACHE: {
    get: async (key: string) => values.get(key) ?? null,
    put: async (key: string, value: string) => { values.set(key, value); },
    delete: async (key: string) => { values.delete(key); },
  } } };
  const host = "blog.example";
  const path = "/snapshot";
  const bytes = Uint8Array.from({ length: 50_003 }, (_, index) => index % 256);
  await storeDocumentCache(locals, host, path, new Response(bytes));
  const saved = JSON.parse(values.get(documentCacheKey(host, path))!);
  assert.equal(saved.body, btoa(String.fromCharCode(...bytes)));
  const restored = await readDocumentCache(locals, host, path);
  assert.ok(restored);
  assert.deepEqual(new Uint8Array(await restored.arrayBuffer()), bytes);
  values.set(documentCacheKey(host, path), JSON.stringify({ ...saved, body: saved.body + "!" }));
  assert.equal(await readDocumentCache(locals, host, path), undefined);
});

test("large HTML snapshots round-trip through bounded gzip decoding", async () => {
  const values = new Map<string, string>();
  const locals = { env: { SERVICE_CACHE: {
    get: async (key: string) => values.get(key) ?? null,
    put: async (key: string, value: string) => { values.set(key, value); },
    delete: async (key: string) => { values.delete(key); },
  } } };
  const host = "blog.example";
  const path = "/compressed";
  const key = documentCacheKey(host, path);
  const generation = translationLocaleGenerationKey("ja-jp");
  values.set(generation, "published");
  const html = '<html data-analytics-enabled="1" data-analytics-consent="exempt">' + "<p>製品の説明</p>".repeat(3000);
  const response = new Response(html, { headers: { "content-type": "text/html; charset=utf-8", vary: "Cookie" } });
  await storeDocumentCache(locals, host, path, response, "", "", { locale: "ja-jp", generation: "published" });
  const stored = JSON.parse(values.get(key)!);
  assert.equal(stored.body, undefined);
  assert.ok(stored.gzipBody.length < html.length);
  const read = (encoding: "gzip" | "identity") => readDocumentCache(locals, host, path, "", "", undefined, undefined, encoding);
  const restored = await read("identity");
  assert.equal(restored?.headers.get("content-encoding"), null);
  assert.equal(restored?.headers.get("vary"), "Cookie, Accept-Encoding");
  assert.equal(await restored?.text(), html);
  const compressed = await read("gzip");
  assert.ok(compressed);
  const visit = await clearRefusedVisitor(new Request(`https://${host}${path}`), compressed);
  assert.equal(visit.headers.get("content-encoding"), "gzip");
  assert.equal(visit.headers.get("vary"), "Cookie, Accept-Encoding");
  assert.match(visit.headers.get("set-cookie") ?? "", /^wu_a=[0-9a-f-]{36}\./);
  const etag = visit.headers.get("etag")!;
  assert.match(etag, /^W\/"cms-gzip-/);
  assert.notEqual(restored?.headers.get("etag"), etag);
  const conditional = new Request(`https://${host}${path}`, { headers: { "if-none-match": etag.slice(2) } });
  const cached = await clearRefusedVisitor(conditional, (await read("gzip"))!);
  const matched = revalidateDocumentSnapshot(conditional, cached);
  assert.equal(matched.status, 304);
  assert.equal(matched.body, null);
  assert.equal(matched.headers.get("content-encoding"), null);
  assert.equal(matched.headers.get("etag"), etag);
  assert.equal(matched.headers.get("vary"), cached.headers.get("vary"));
  assert.equal(matched.headers.get("set-cookie"), cached.headers.get("set-cookie"));
  assert.match(matched.headers.get("set-cookie") ?? "", /^wu_a=/);
  const older = new Request(conditional.url, { headers: { "if-none-match": '"older"' } });
  const outdated = revalidateDocumentSnapshot(older, (await read("gzip"))!);
  assert.equal(outdated.status, 200);
  assert.equal(gunzipSync(Buffer.from(await outdated.arrayBuffer())).toString(), html);
  const conflicting = new Request(conditional.url, { headers: { "if-match": '"other"', "if-none-match": etag } });
  assert.equal(revalidateDocumentSnapshot(conflicting, (await read("gzip"))!).status, 200);
  const bytes = new Uint8Array(await visit.arrayBuffer());
  assert.equal(Number(visit.headers.get("content-length")), bytes.byteLength);
  assert.equal(gunzipSync(bytes).toString(), html);
  bytes.fill(0);
  restored?.headers.set("content-type", "text/plain");
  const repeated = await read("identity");
  assert.match(repeated?.headers.get("content-type") ?? "", /^text\/html/);
  assert.equal(await repeated?.text(), html);
  assert.equal(gunzipSync(Buffer.from(await (await read("gzip"))!.arrayBuffer())).toString(), html);
  values.set(generation, "next");
  assert.equal(await read("identity"), undefined);
  assert.equal(await read("gzip"), undefined);
  values.set(generation, "published");
  values.set(key, JSON.stringify({ ...stored, visitor: undefined, gzipDigest: undefined }));
  const legacy = await read("gzip");
  assert.equal(legacy?.headers.get("content-encoding"), null);
  assert.equal(await legacy?.text(), html);
  values.set(key, JSON.stringify({ ...stored, visitor: [false, true, true, 0] }));
  const mismatched = await read("gzip");
  assert.equal(mismatched?.headers.get("content-encoding"), null);
  assert.equal(await mismatched?.text(), html);
  for (const gzipBody of [btoa("invalid gzip"), gzipSync(new Uint8Array(1_048_577)).toString("base64")]) {
    values.set(key, JSON.stringify({ ...stored, gzipBody }));
    assert.equal(await read("gzip"), undefined);
  }
  const updated = html + "<!-- revised -->";
  await storeDocumentCache(locals, host, path, new Response(updated, { headers: response.headers }), "", "",
    { locale: "ja-jp", generation: "published" });
  const replaced = revalidateDocumentSnapshot(conditional, (await read("gzip"))!);
  assert.equal(replaced.status, 200);
  assert.notEqual(replaced.headers.get("etag"), etag);
  assert.equal(gunzipSync(Buffer.from(await replaced.arrayBuffer())).toString(), updated);
});

test("document encoding honors explicit gzip, identity preference, and exclusions", () => {
  assert.equal(preferredDocumentEncoding(null), "identity");
  assert.equal(preferredDocumentEncoding(""), "identity");
  assert.equal(preferredDocumentEncoding("br, GZip"), "gzip");
  assert.equal(preferredDocumentEncoding("*;q=0.8"), "gzip");
  assert.equal(preferredDocumentEncoding("gzip;q=0, *"), "identity");
  assert.equal(preferredDocumentEncoding("gzip;q=0.2, identity;q=0.8"), "identity");
  assert.equal(preferredDocumentEncoding("gzip;q=0.8, identity;q=0"), "gzip");
  assert.equal(preferredDocumentEncoding("gzip;q=invalid, *"), "identity");
});

test("a document rendered before a locale change is stored under its old generation", async () => {
  const memory = new Map<string, string>();
  const locals = { env: { SERVICE_CACHE: {
    get: async (key: string) => memory.get(key) ?? null,
    put: async (key: string, value: string) => { memory.set(key, value); },
    delete: async (key: string) => { memory.delete(key); },
  } } };
  const place = { country: "", region: "" };
  const path = (generation: string | null) => generation ? "/example " + generation : "/example";
  const before = await readDocumentCacheState(locals, place);
  memory.set(localeRoutingCacheGenerationKey, "new-locales");
  await storeDocumentCache(locals, "blog.example", path(before.generation), new Response("Previous routing"));
  const after = await readDocumentCacheState(locals, place);
  assert.notEqual(after.generation, before.generation);
  assert.equal(await readDocumentCache(locals, "blog.example", path(after.generation)), undefined);
  const host = "blog.example";
  const collectionPath = "/example";
  const paginationPath = "/example/page/2";
  const unrelatedPath = "/another";
  const keysFor = async (path: string, search = "") =>
    documentCachePaths(path, search, await readDocumentCacheState(locals, place, { host, path }));
  const previous = await keysFor(collectionPath);
  const previousQuery = await keysFor(collectionPath, "?page=2");
  const previousPagination = await keysFor(paginationPath);
  const previousUnrelated = await keysFor(unrelatedPath);
  await storeDocumentCache(locals, host, previousPagination.exact, new Response("Real nested page"));
  await storeDocumentCache(locals, host, previousUnrelated.exact, new Response("Other page"));

  memory.set(pageDocumentPathGenerationKey(host, collectionPath)!, "new-page");
  await storeDocumentCache(locals, host, previous.exact, new Response("Old slow collection"));
  await storeDocumentCache(locals, host, previousQuery.exact, new Response("Old slow query pagination"));
  await storeDocumentCache(locals, host, previousPagination.virtual, new Response("Old slow virtual pagination"));

  const next = await keysFor(collectionPath);
  const nextQuery = await keysFor(collectionPath, "?page=2");
  const nextPagination = await keysFor(paginationPath);
  const nextUnrelated = await keysFor(unrelatedPath);
  assert.equal(await readDocumentCache(locals, host, next.exact), undefined);
  assert.equal(await readDocumentCache(locals, host, nextQuery.exact), undefined);
  assert.equal(await readDocumentCache(locals, host, nextPagination.virtual), undefined);
  assert.equal(await (await readDocumentCache(locals, host, nextPagination.exact))?.text(), "Real nested page");
  assert.equal(await (await readDocumentCache(locals, host, nextUnrelated.exact))?.text(), "Other page");

  memory.set(htmlDocumentPathGenerationKey(host, collectionPath)!, "clear-html-page");
  await storeDocumentCache(locals, host, next.exact, new Response("Current collection"));
  await storeDocumentCache(locals, host, nextQuery.exact, new Response("Current query pagination"));
  await storeDocumentCache(locals, host, nextPagination.virtual, new Response("Current virtual pagination"));
  assert.equal(await readDocumentCache(locals, host, (await keysFor(collectionPath)).exact), undefined);
  assert.equal(await readDocumentCache(locals, host, (await keysFor(collectionPath, "?page=2")).exact), undefined);
  assert.equal(await readDocumentCache(locals, host, (await keysFor(paginationPath)).virtual), undefined);
  assert.equal(await (await readDocumentCache(locals, host, (await keysFor(paginationPath)).exact))?.text(), "Real nested page");
  assert.equal(await (await readDocumentCache(locals, host, (await keysFor(unrelatedPath)).exact))?.text(), "Other page");
  memory.set(htmlDocumentGenerationKey, "clear-html-site");
  await storeDocumentCache(locals, host, nextUnrelated.exact, new Response("Old slow site document"));
  assert.equal(await readDocumentCache(locals, host, (await keysFor(unrelatedPath)).exact), undefined);
});

test("Worker archives restore the current HTML and isolate languages, variants and expiry", async t => {
  const clock = t.mock.method(Date, "now", () => 1_000_000);
  const values = new Map<string, string>();
  const objects = new Map<string, DocumentArchiveDurableObject>();
  const archived = new Map<string, unknown>();
  const requests: string[] = [];
  const reads: string[][] = [];
  const origin = "https://archive.example.com";
  const host = new URL(origin).hostname;
  const path = "/ja-jp";
  const locale = "ja-jp";
  const generationKey = translationLocaleGenerationKey(locale);
  const locals = { env: {
    NODE_ENV: "production", CLOUDFLARE_DOCUMENT_EDGE_HOSTS: host, CLOUDFLARE_DOCUMENT_ARCHIVE_HOSTS: host,
    SERVICE_CACHE: {
      async get(key: string | string[]) {
        if (Array.isArray(key)) reads.push(key);
        return Array.isArray(key) ? new Map(key.map(name => [name, values.get(name) ?? null])) : values.get(key) ?? null;
      },
      async put(key: string, value: string) { values.set(key, value); },
      async delete(key: string) { values.delete(key); },
    },
    DOCUMENT_ARCHIVE: {
      idFromName: (name: string) => name,
      get(id: string) {
        let object = objects.get(id);
        if (!object) {
          object = new DocumentArchiveDurableObject({ storage: {
            async get<T>(key: string) { return archived.get(id + key) as T | undefined; },
            async put<T>(key: string, value: T) { archived.set(id + key, value); },
            async delete(key: string) { return archived.delete(id + key); },
            async setAlarm() {},
          } });
          objects.set(id, object);
        }
        return { fetch: (url: string, init: RequestInit) => {
          const request = new Request(url, init);
          requests.push(request.method);
          return object.fetch(request);
        } };
      },
    },
  } };
  values.set(generationKey, "one");
  const state = () => readDocumentCacheState(locals, { country: "", region: "" }, { host, path },
    { request: new Request(origin + path), origin, search: "" });
  const current = await state();
  const { exact } = documentCachePaths(path, "", current);
  const variant = "opt-in|";
  const store = (body: string, generation: string) => storeDocumentCache(locals, host, exact, new Response(body, { headers: {
    "content-type": "text/html", "cache-control": "private, no-cache", "cache-tag": "cms:site:archive",
    "set-cookie": "visitor=private", vary: "cookie",
  } }), variant, origin, { locale, generation });
  const read = async (vary = variant) => readDocumentCache(locals, host, exact, vary, origin, undefined, undefined, undefined, (await state()).localeGeneration);
  await store("First version", "one");
  assert.equal(await (await read())?.text(), "First version");
  assert.deepEqual(requests, ["PUT"]);
  const key = [...values.keys()].find(key => key.startsWith("page-document:"))!;
  const previous = values.get(key)!;
  values.set(generationKey, "two");
  await store("Second version", "two");
  values.set(key, previous);
  const restored = await read();
  assert.equal(await restored?.text(), "Second version");
  assert.equal(restored?.headers.get("set-cookie"), null);
  assert.equal(await read("opt-out|"), undefined);
  values.delete(key);
  assert.equal(await (await read())?.text(), "Second version");
  registerServiceAppContext(host => ({
    configuration: { allowedOrigins: [] }, platform: host,
    async geo() { return { async resolve() { return {}; } }; },
  }));
  const url = new URL(path, origin);
  const render = (request: Request) => cacheDocuments({ url, request, locals } as Parameters<typeof cacheDocuments>[0], async () => new Response("Candidate version", { headers: {
    "content-type": "text/html", "cache-control": "private, no-cache", "cache-tag": "cms:site:archive",
    "x-cms-document-cache": "public", "x-cms-consent-mode": "opt-in", vary: "cookie",
    [documentLocaleHeader]: locale, [documentTranslationGenerationHeader]: "candidate",
  } }));
  const publicKeys = [...values];
  assert.equal(await prepareDocumentArchive(url.href, { locale, generation: "unrelated" }, render), false);
  assert.equal(await prepareDocumentArchive(url.href, { locale, generation: "candidate" }, render), true);
  assert.deepEqual([...values], publicKeys);
  assert.equal(await (await read())?.text(), "Second version");
  values.set(generationKey, "candidate");
  assert.equal(await (await read())?.text(), "Candidate version");
  registerServiceAppContext(host => ({
    configuration: { allowedOrigins: [], documentConsentMode: ({ countryCode, isEuCountry, regionCode }) => consentVisitMode(countryCode, isEuCountry, regionCode) },
    platform: host,
    async geo() {
      return { async resolve(context: never) { return (context as { cf?: { countryCode: string; regionCode: string } }).cf ?? {}; } };
    },
  }));
  const coldRequest = new Request(url);
  Reflect.set(coldRequest, "cf", { countryCode: "CA", regionCode: "CA-QC" });
  const visitor = await resolveDocumentVisitor(coldRequest, locals);
  const coldState = await readDocumentCacheState(locals, visitor.place, { host, path }, { request: coldRequest, origin, search: "" }, visitor.consentMode);
  assert.equal(coldState.mode, "opt-in");
  assert.equal(reads.at(-1)?.some(name => name.startsWith("consent-mode:")), false);
  const coldHit = await readDocumentCache(locals, host, exact, documentCacheVary(coldRequest, coldState.mode!), origin,
    undefined, undefined, undefined, coldState.localeGeneration);
  assert.equal(await coldHit?.text(), "Candidate version");
  const ontario = new Request(url);
  Reflect.set(ontario, "cf", { countryCode: "CA", regionCode: "CA-ON" });
  assert.equal((await resolveDocumentVisitor(ontario, locals)).consentMode, "open");

  const sharedGeneration = "shared-candidate";
  values.set(documentGenerationKey, "site-before-shared-cutover");
  const prepareShared = (generation: string, rendered: boolean) => withPublicDocumentCapture(url, () =>
    prepareDocumentArchive(url.href, { locale, generation }, request =>
      cacheDocuments({ url, request, locals } as Parameters<typeof cacheDocuments>[0], async () => {
        const capture = readPublicDocumentCapture(request)!;
        capture.browserConsentRendered = rendered;
        return new Response('<html data-analytics-enabled="1" data-cms-consent-delivery="browser">Shared candidate</html>', { headers: {
          "content-type": "text/html", "cache-control": "private, no-cache", "cache-tag": "cms:site:archive",
          vary: "cookie, cf-ipcountry", "x-cms-document-cache": "public", "x-cms-consent-mode": "opt-in",
          "content-language": "ja-JP", "content-security-policy": "default-src 'self'", "set-cookie": "private=builder",
          [documentLocaleHeader]: locale, [documentTranslationGenerationHeader]: sharedGeneration,
        } });
      })), true);
  assert.equal(await prepareShared("unrelated", true), false);
  assert.equal(await prepareShared(sharedGeneration, false), false);
  const writesBefore = requests.filter(method => method === "PUT").length;
  assert.equal(await prepareShared(sharedGeneration, true), true);
  assert.equal(requests.filter(method => method === "PUT").length, writesBefore + 1);
  assert.equal(await read(""), undefined);

  const sharedLocals = { env: { ...locals.env, CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: url.href } };
  const readShared = (headers: HeadersInit, requestLocals = sharedLocals) => cacheDocuments({
    url, request: new Request(url, { headers }), locals: requestLocals,
  } as Parameters<typeof cacheDocuments>[0], async () => new Response(null, { status: 204 }));
  values.set(generationKey, sharedGeneration);
  assert.equal(await read(""), undefined);
  const requestsBeforeShared = requests.length;
  const shared = await readShared({ cookie: "wu_a=existing" });
  assert.match(await shared.text(), /Shared candidate/);
  assert.deepEqual(requests.slice(requestsBeforeShared), ["GET"]);
  assert.equal(shared.headers.get("set-cookie"), null);
  assert.equal(shared.headers.get("cache-control"), "private, no-cache");
  assert.equal(shared.headers.get("cloudflare-cdn-cache-control"), "no-store");
  const captureForPublication = (generation: string) => withPublicDocumentCapture(url, async capture => {
    const response = await readShared({});
    return { ready: capture.ready, html: await response.text(), headers: response.headers };
  }, true, generation);
  const publication = await captureForPublication(sharedGeneration);
  assert.equal(publication.ready, true);
  assert.match(publication.html, /Shared candidate/);
  assert.equal(publication.headers.get("content-language"), "ja-JP");
  assert.equal(publication.headers.get("content-security-policy"), "default-src 'self'");
  assert.equal(publication.headers.get("set-cookie"), null);
  assert.equal((await captureForPublication("different-translation")).ready, false);
  assert.equal((await readShared({ cookie: "account=private" })).status, 204);
  assert.equal((await readShared({ authorization: "Bearer test" })).status, 204);
  assert.equal((await readShared({}, { env: { ...sharedLocals.env, CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: "" } })).status, 204);
  values.set(documentGenerationKey, "site-after-shared-cutover");
  assert.equal((await readShared({})).status, 204);
  assert.equal((await captureForPublication(sharedGeneration)).ready, false);
  values.delete(documentGenerationKey);
  values.set(generationKey, "candidate");

  const root = new URL("/", origin);
  values.set(localeRoutingCacheGenerationKey, "routing-one");
  values.set(publicHostCacheKey(host), JSON.stringify({ host, documentLocale: locale, localeGeneration: "routing-one" }));
  const rootState = () => readDocumentCacheState(locals, { country: "DE", region: "" }, { host, path: "/" },
    { request: new Request(root), origin, search: "" }, "opt-in");
  const prepareHomepage = (address: URL, language: string, body: string) => prepareDocumentArchive(address.href, { locale: language, generation: "candidate" }, request =>
    cacheDocuments({ url: address, request, locals } as Parameters<typeof cacheDocuments>[0], async () => new Response(body, { headers: {
      "content-type": "text/html", "cache-control": "private, no-cache", "cache-tag": "cms:site:archive", vary: "cookie",
      "x-cms-document-cache": "public", "x-cms-consent-mode": "opt-in",
      [documentLocaleHeader]: language, [documentTranslationGenerationHeader]: "candidate",
    } })));
  assert.equal(await prepareHomepage(root, locale, "Candidate homepage"), true);
  const readRoot = async () => {
    const current = await rootState();
    return readDocumentCache(locals, host, documentCachePaths("/", "", current).exact, variant, origin,
      undefined, undefined, undefined, current.localeGeneration);
  };
  assert.equal(await (await readRoot())?.text(), "Candidate homepage");
  values.set(localeRoutingCacheGenerationKey, "routing-two");
  assert.equal((await rootState()).localeGeneration, undefined);
  assert.equal(await readRoot(), undefined);
  values.set(publicHostCacheKey(host), JSON.stringify({ host, documentLocale: "en", localeGeneration: "routing-two" }));
  assert.equal((await rootState()).localeGeneration?.locale, "en");
  assert.equal(await readRoot(), undefined);

  const ja = new URL("/ja", origin);
  const route = { host, documentLocale: "en", localeGeneration: "routing-two", localeRouting: "path", supportedLocales: ["en", "ja"] };
  values.set(publicHostCacheKey(host), JSON.stringify(route));
  values.set(translationLocaleGenerationKey("ja"), "candidate");
  const routeState = (url: URL) => readDocumentCacheState(locals, { country: "DE", region: "" }, { host, path: url.pathname },
    { request: new Request(url), origin, search: "" }, "opt-in");
  const localized = await routeState(ja);
  assert.equal(localized.localeGeneration?.locale, "ja");
  assert.deepEqual(reads.at(-1)?.slice(-2), [publicHostCacheKey(host), translationLocaleGenerationKey("ja")]);
  assert.equal((await routeState(new URL("/faq", origin))).localeGeneration, undefined);
  assert.equal(await prepareHomepage(ja, "ja", "Candidate short locale"), true);
  const localizedKey = documentCachePaths(ja.pathname, "", localized).exact;
  assert.equal(await (await readDocumentCache(locals, host, localizedKey, variant, origin,
    undefined, undefined, undefined, localized.localeGeneration))?.text(), "Candidate short locale");
  values.set(publicHostCacheKey(host), JSON.stringify({ ...route, localeRouting: "host" }));
  assert.equal((await routeState(ja)).localeGeneration, undefined);
  values.delete(localeRoutingCacheGenerationKey);

  values.set(generationKey, "three");
  assert.equal(await read(), undefined);
  values.set(generationKey, "two");
  clock.mock.mockImplementation(() => 1_300_001);
  assert.equal(await read(), undefined);
  const expiredWrite = await objects.values().next().value!.fetch(new Request("https://document-archive.invalid/", { method: "PUT", body: previous }));
  assert.equal(expiredWrite.status, 409);
  for (const object of objects.values()) await object.alarm();
  assert.equal(archived.size, 0);
});

test("only an internal document preparation can select a candidate translation generation", async () => {
  const origin = "https://example.test";
  const path = "/ja-jp";
  const candidate = { locale: "ja-jp", generation: "release-candidate" };
  const locals = {};
  const assetRefills: (boolean | undefined)[] = [];
  setThemeRequestRuntime(locals, {
    async handle() {
      assetRefills.push(readQueryMemo()?.deferPageAssetRefill);
      const selected = readQueryMemo()?.documentCandidate ?? null;
      return { status: 200, result: { type: "json", data: selected } };
    },
  });
  const read = (request: Request) => readPublicPage(locals, { host: "example.test", path, origin, search: "" }, request);
  await prepareDocumentArchive(origin + path, candidate, async request => {
    assert.deepEqual(await read(request), candidate);
    return new Response("Candidate page");
  });
  const visitor = new Request(origin + path, { headers: { [documentTranslationGenerationHeader]: candidate.generation } });
  assert.equal(await read(visitor), null);
  const warm = new Request(origin + path, { headers: { [warmDocumentCacheHeader]: "1" } });
  assert.equal(await read(warm), null);
  assert.deepEqual(assetRefills.slice(-2), [true, false]);
});

test("the visitor disconnect signal reaches internal page reads", async () => {
  const controller = new AbortController();
  const entered = Promise.withResolvers<AbortSignal>();
  const locals = {};
  setThemeRequestRuntime(locals, {
    async handle(request) {
      entered.resolve(request.signal);
      return { status: 404 };
    },
  });
  const url = new URL("https://example.test/ja-jp");
  const request = new Request(url, { signal: controller.signal });
  const reading = readPublicPage(locals, { host: url.host, path: url.pathname, origin: url.origin, search: "" }, request);
  const signal = await entered.promise;
  assert.equal(signal.aborted, false);
  controller.abort();
  assert.equal(signal.aborted, true);
  await reading;
});

test("the Worker edge cache preserves document variants and excludes visitor cookies", async t => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "caches");
  const edge = new Map<string, Response>();
  let edgeFailure: "open" | "match" | undefined;
  Object.defineProperty(globalThis, "caches", { configurable: true, value: {
    async open() {
      if (edgeFailure === "open") throw new Error("Cache API unavailable");
      return {
        match: async (request: Request) => {
          if (edgeFailure === "match") throw new Error("Cache API read failed");
          return edge.get(request.url)?.clone();
        },
        put: async (request: Request, response: Response) => {
          assert.equal(response.headers.get("set-cookie"), null);
          assert.equal(response.headers.get("cache-tag"), "cms:site:site:page:about");
          edge.set(request.url, response);
        },
      };
    },
  } });
  try {
    const values = new Map<string, string>();
    const kvReads: (string | string[])[] = [];
    const locals = { env: {
      NODE_ENV: "production",
      CLOUDFLARE_DOCUMENT_EDGE_HOSTS: "www.example.com",
      SERVICE_CACHE: {
        async get(key: string | string[]) {
          kvReads.push(key);
          return Array.isArray(key) ? new Map(key.map(name => [name, values.get(name) ?? null])) : values.get(key) ?? null;
        },
        put: async (key: string, value: string) => { values.set(key, value); },
        delete: async (key: string) => { values.delete(key); },
      },
    } };
    const origin = "https://www.example.com";
    const opts = { headers: {
      "content-type": "text/html",
      "cache-control": "private, no-cache",
      "cache-tag": "cms:site:site:page:about",
      "set-cookie": "visitor=fixture-only",
    } };
    await storeDocumentCache(locals, "www.example.com", "/about", new Response("Consent A", opts), "opt-in|", origin);
    await storeDocumentCache(locals, "www.example.com", "/about", new Response("Consent B", opts), "opt-out|", origin);
    assert.equal(edge.size, 2);
    const misses: string[] = [];
    const recordMiss = (miss: { reason: string; kv: string }) => misses.push(`${miss.reason}:${miss.kv}`);
    const savedEdge = [...edge.entries()];
    edge.clear();
    await readDocumentCache(locals, "www.example.com", "/about", "opt-in|", origin, recordMiss);
    const [key, value] = [...values.entries()][0]!;
    assert.ok(!key.includes("\n"));
    const snapshot = JSON.parse(value);
    edge.clear();
    values.set(key, JSON.stringify({ ...snapshot, expiresAt: Date.now() - 1 }));
    assert.equal(await readDocumentCache(locals, "www.example.com", "/about", "opt-in|", origin, recordMiss), undefined);
    values.set(key, JSON.stringify({ ...snapshot, locale: "en-us", translationGeneration: "previous" }));
    values.set("cms-translation-generation:en-us", "current");
    assert.equal(await readDocumentCache(locals, "www.example.com", "/about", "opt-in|", origin, recordMiss), undefined);
    values.clear();
    assert.equal(await readDocumentCache(locals, "www.example.com", "/about", "opt-in|", origin, recordMiss), undefined);
    assert.deepEqual(misses, ["edge_miss:hit", "expired:hit", "locale_generation_changed:hit", "edge_miss:miss"]);
    values.set(key, JSON.stringify({ ...snapshot, expiresAt: Date.now() - 1000 }));
    await storeDocumentCache(locals, "www.example.com", "/about", new Response("Fresh consent A", opts),
      "opt-in|", origin, undefined, recordMiss);
    assert.equal(misses.at(-1), "expired:hit");
    assert.equal(await (await readDocumentCache(locals, "www.example.com", "/about", "opt-in|", origin))?.text(), "Fresh consent A");
    for (const failure of ["open", "match"] as const) {
      edgeFailure = failure;
      const fallback = await readDocumentCache(locals, "www.example.com", "/about", "opt-in|", origin, recordMiss);
      assert.equal(await fallback?.text(), "Fresh consent A");
      assert.equal(fallback?.headers.get("x-sitenera-edge-cache"), "MISS");
      assert.equal(misses.at(-1), "edge_unavailable:hit");
    }
    edgeFailure = undefined;
    edge.clear();
    const now = Date.now();
    const clock = t.mock.method(Date, "now", () => now);
    try {
      values.set(key, JSON.stringify({ ...snapshot, expiresAt: now + 500 }));
      assert.equal(await (await readDocumentCache(locals, "www.example.com", "/about", "opt-in|", origin))?.text(), "Consent A");
      assert.equal(edge.size, 0);
      values.set(key, JSON.stringify({ ...snapshot, expiresAt: "broken" }));
      assert.equal(await readDocumentCache(locals, "www.example.com", "/about", "opt-in|", origin, recordMiss), undefined);
      assert.equal(misses.at(-1), "invalid_snapshot:hit");
    } finally {
      clock.mock.restore();
    }
    for (const [url, response] of savedEdge) edge.set(url, response);
    values.clear();
    for (const [variant, expected] of [["opt-in|", "Consent A"], ["opt-out|", "Consent B"]]) {
      const result = await readDocumentCache(locals, "www.example.com", "/about", variant, origin);
      assert.equal(result?.headers.get("x-sitenera-edge-cache"), "HIT");
      assert.equal(result?.headers.get("cache-control"), "private, no-cache");
      assert.equal(result?.headers.get("set-cookie"), null);
      assert.equal(await result?.text(), expected);
    }
    assert.equal(await readDocumentCache(locals, "www.example.com", "/about", "", origin), undefined);
    assert.equal(await readDocumentCache(locals, "other.example.com", "/about", "opt-in|", "https://other.example.com"), undefined);
    const generations: string[] = [];
    const seenAt = Date.now();
    const saveGeneration = (generation: string, observedAt = seenAt) => storeDocumentCache(
      locals, "www.example.com", "/about " + generation, new Response(generation, opts), "opt-in|", origin,
      undefined, undefined, { path: "/about", generation, observedAt, report: miss => generations.push(miss.reason) },
    );
    values.set("page-document-generation:entries", "one");
    await saveGeneration("one");
    await saveGeneration("one");
    values.set("page-document-generation:entries", "two");
    await saveGeneration("two");
    assert.deepEqual(generations, ["document_generation_changed"]);
    await saveGeneration("one");
    await saveGeneration("two");
    assert.deepEqual(generations, ["document_generation_changed"]);
    values.set("page-document-generation:entries", "three");
    await saveGeneration("three", seenAt + 301_000);
    assert.deepEqual(generations, ["document_generation_changed"]);

    const host = "www.example.com";
    const target = { host, path: "/ja-jp/docs" };
    const place = { country: "", region: "" };
    const lookup = { request: new Request(origin + target.path), origin, search: "" };
    const japanese = translationLocaleGenerationKey("ja-jp");
    const actual = translationLocaleGenerationKey("en-us");
    values.set(japanese, "ja-v1");
    values.set(actual, "en-v1");
    const state = () => readDocumentCacheState(locals, place, target, lookup);
    const { exact } = documentCachePaths(target.path, "", await state());
    const readLocalized = async () => {
      const current = await state();
      const { exact } = documentCachePaths(target.path, "", current);
      return readDocumentCache(locals, host, exact, "", origin, undefined, undefined, undefined, current.localeGeneration);
    };
    await storeDocumentCache(locals, host, exact, new Response("Japanese", opts), "", origin, { locale: "ja-jp", generation: "ja-v1" });
    kvReads.length = 0;
    const firstLocalized = await readLocalized();
    assert.ok(firstLocalized);
    assert.equal(await firstLocalized.text(), "Japanese");
    assert.equal(kvReads.length, 1);
    assert.ok(Array.isArray(kvReads[0]) && kvReads[0].includes(japanese));
    firstLocalized.headers.set("x-per-request-test", "first");
    const secondLocalized = await readLocalized();
    assert.equal(secondLocalized?.headers.get("x-per-request-test"), null);
    assert.equal(await secondLocalized?.text(), "Japanese");
    await storeDocumentCache(locals, host, exact, new Response("Updated Japanese", opts), "", origin, { locale: "ja-jp", generation: "ja-v1" });
    assert.equal(await (await readLocalized())?.text(), "Updated Japanese");
    values.set(japanese, "ja-v2");
    assert.equal(await readLocalized(), undefined);

    await storeDocumentCache(locals, host, exact, new Response("English", opts), "", origin, { locale: "en-us", generation: "en-v1" });
    kvReads.length = 0;
    assert.equal(await (await readLocalized())?.text(), "English");
    assert.equal(kvReads.length, 2);
    assert.equal(kvReads[1], actual);
    values.set(actual, "en-v2");
    assert.equal(await readLocalized(), undefined);
    const oversizedPrefix = { host, path: "/ja" + "-longtext".repeat(80) };
    assert.equal((await readDocumentCacheState(locals, place, oversizedPrefix, lookup)).localeGeneration, undefined);
    assert.equal((await readDocumentCacheState(locals, place, { host, path: "/my-account" }, lookup)).localeGeneration, undefined);

    const missing = new Response("Japanese 404", { ...opts, status: 404 });
    await storeDocumentCache(locals, host, exact, missing, "", origin, { locale: "ja-jp", generation: "ja-v2" });
    const checkMissing = async (source: "HIT" | "MISS") => {
      const response = await readLocalized();
      assert.equal(response?.status, 404);
      assert.equal(response.headers.get("x-sitenera-edge-cache"), source);
      assert.equal(await response.text(), "Japanese 404");
    };
    kvReads.length = 0;
    await checkMissing("HIT");
    assert.equal(kvReads.length, 1);
    edge.clear();
    kvReads.length = 0;
    await checkMissing("MISS");
    assert.equal(kvReads.length, 2);
    await checkMissing("HIT");
    values.set(htmlDocumentPathGenerationKey(host, target.path)!, "newly-published");
    assert.equal(await readLocalized(), undefined);
    const publishedPath = documentCachePaths(target.path, "", await state()).exact;
    await storeDocumentCache(locals, host, publishedPath, new Response("Published Japanese page", opts), "", origin,
      { locale: "ja-jp", generation: "ja-v2" });
    const published = await readLocalized();
    assert.equal(published?.status, 200);
    assert.equal(await published.text(), "Published Japanese page");

  } finally {
    if (prior) Object.defineProperty(globalThis, "caches", prior);
    else Reflect.deleteProperty(globalThis, "caches");
  }
});

test("a long referer keeps its origin", () => {
  const referer = `https://old.example/${"a".repeat(2100)}`;
  assert.equal(publicPageReferer(referer), "https://old.example");
  assert.equal(publicPageReferer("https://old.example/docs"), "https://old.example/docs");
  assert.equal(publicPageReferer(null), undefined);
});

test("a recovery sink page is not reused for another host referer", async () => {
  assert.equal(refererHost("https://old.example/docs"), "old.example");
  assert.equal(refererHost("https://Old.Example./docs"), "old.example");
  assert.equal(refererHost("not a url"), undefined);
  assert.equal(documentCacheAllowsReferer(null, "new.example", "old.example"), true);
  assert.equal(documentCacheAllowsReferer("Referer", "new.example", undefined), true);
  assert.equal(documentCacheAllowsReferer("Referer", "new.example", "new.example"), true);
  assert.equal(documentCacheAllowsReferer("cookie, Referer", "new.example", "old.example"), false);
  const stored = new Response("page", { headers: { vary: "Referer", "cache-control": "public, max-age=60", "cloudflare-cdn-cache-control": "public, max-age=300" } });
  assert.equal(refererCachedDocument(stored, "new.example", "old.example"), undefined);
  assert.equal(stored.headers.get("cache-control"), "public, max-age=60");
  const same = new Response("page", { headers: { vary: "Referer", "cache-control": "public, max-age=60", "cloudflare-cdn-cache-control": "public, max-age=300" } });
  assert.equal(refererCachedDocument(same, "new.example", "new.example")?.headers.get("cache-control"), "no-store");
  assert.equal(same.headers.get("cloudflare-cdn-cache-control"), null);
  const direct = new Response("page", { headers: { vary: "Referer", "cache-control": "public, max-age=60" } });
  assert.equal(refererCachedDocument(direct, "new.example", undefined)?.headers.get("cache-control"), "public, max-age=60");
  const cached = await renderPayload(new Request("https://new.example/"), {}, {
    kind: "page",
    status: 200,
    cache: { mode: "public", tags: [] },
    varyReferer: true,
    consent: { enabled: false },
    analytics: { enabled: false, consent: "required" },
  } as never);
  assert.ok(!(cached instanceof Response));
  assert.equal(cached.headers.get("vary"), "Referer");
  assert.equal(cached.headers.get("cache-control"), "public, max-age=0");
  const personal = await renderPayload(new Request("https://new.example/"), {}, {
    kind: "page",
    status: 200,
    cache: { mode: "public", tags: [] },
    varyReferer: true,
    consent: { enabled: false },
    analytics: { enabled: true, consent: "exempt" },
  } as never);
  assert.ok(!(personal instanceof Response));
  assert.equal(personal.headers.get("vary"), "cookie, cf-ipcountry, cf-region-code, Referer");
});

test("a restored domain asks the browser to drop cached redirects", async () => {
  const restored = await renderPayload(new Request("https://old.example/?restore=1"), {}, {
    kind: "page",
    status: 200,
    cache: { mode: "no-store", tags: [] },
    clearSiteCache: true,
    consent: { enabled: false },
    analytics: { enabled: false, consent: "required" },
  } as never);
  assert.ok(!(restored instanceof Response));
  assert.equal(restored.headers.get("clear-site-data"), "\"cache\"");
  assert.equal(restored.headers.get("cache-control"), "no-store");
});

test("redirect locations cannot carry header breaks", async () => {
  const poisoned = await renderPayload(new Request("https://blog.example/old"), {}, {
    kind: "redirect",
    status: 301,
    location: "/new\r\nSet-Cookie: a=1",
    cache: "no-store",
    translationComplete: true,
  });
  assert.ok(poisoned instanceof Response);
  assert.equal(poisoned.status, 400);
  const clean = await renderPayload(new Request("https://blog.example/old"), {}, {
    kind: "redirect",
    status: 301,
    location: "/new",
    cache: "public",
    translationComplete: true,
  });
  assert.ok(clean instanceof Response);
  assert.equal(clean.status, 301);
  assert.equal(clean.headers.get("location"), "/new");
  const typed = await renderPayload(new Request("https://blog.example/typed.txt"), {}, {
    kind: "file",
    status: 200,
    path: "/typed.txt",
    contentType: "text/plain\r\nSet-Cookie: a=1",
    body: "hi",
    cache: "public",
    translationComplete: true,
  });
  assert.ok(typed instanceof Response);
  assert.equal(typed.status, 400);
});

test("public theme helpers resolve entry paths and localized URLs", () => {
  const payload = {
    kind: "page",
    site: { id: "site", fields: {} },
    module: { id: "module", key: "page", name: "Page", routePrefix: "", fields: {} },
    entry: { id: "current", fields: {} },
    locale: { code: "zh-cn", og: "zh_CN", prefixed: false },
    refs: {
      asset: { link: [
        { id: "link-1", title: "\u5916\u90e8", url: "https://example.com" },
        { id: "link-2", title: "\u5173\u4e8e", url: "/about" },
      ] },
      module: { article: [{ id: "post-1", moduleKey: "article", path: "/posts/hello", fields: { title: "\u6587\u7ae0" } }] },
    },
  } as unknown as PagePayload;
  assert.equal(entryHref({ id: "post-1", path: "/archive/hello", page: { slots: {} } }), "/archive/hello");
  assert.equal(entryHref({ id: "post-1", path: "/archive/hello" }, { locale: "zh-cn", localePrefixed: true }), "/zh-cn/archive/hello");
  assert.equal(localeHref("/", { locale: "zh-cn", localePrefixed: true }), "/zh-cn");
  assert.equal(localeHref("/?utm=1", { locale: "zh-cn", localePrefixed: true }), "/zh-cn?utm=1");
  assert.equal(localeHref("/#top", { locale: "zh-cn", localePrefixed: true }), "/zh-cn#top");
  assert.equal(localeHref("/posts/hello?x=1#y", { locale: "zh-cn", localePrefixed: true }), "/zh-cn/posts/hello?x=1#y");
  assert.equal(localeHref("/zh-cn?x=1", { locale: "zh-cn", localePrefixed: true }), "/zh-cn?x=1");
  assert.equal(localeHref("/zh-cn#top", { locale: "zh-cn", localePrefixed: true }), "/zh-cn#top");
  assert.equal(localeHref("/ZH-CN/about?x=1", { locale: "zh-cn", localePrefixed: true }), "/zh-cn/about?x=1");
  assert.equal(localeHref("/about", { locale: "zh-hant", localePrefixed: true }), "/zh-hant/about");
  assert.equal(localeHref("/", { locale: "zh-hant", localePrefixed: true }), "/zh-hant");
  assert.equal(localeHref("/zh-hant/about?x=1#y", { locale: "zh-hant", localePrefixed: true }), "/zh-hant/about?x=1#y");
  assert.equal(localeHref("/ZH-HANT/about", { locale: "zh-hant", localePrefixed: true }), "/zh-hant/about");
  assert.equal(localeHref("/about", { locale: "zh-hant", localePrefixed: false }), "/about");
  assert.equal(localeHref("/about", { locale: "fil", localePrefixed: true }), "/fil/about");
  assert.equal(localeHref("/_/public/storage/content?deliveryPath=a", { locale: "zh-cn", localePrefixed: true }), "/_/public/storage/content?deliveryPath=a");
  assert.equal(localeHref("/\\evil.com", { locale: "zh-cn", localePrefixed: true }), "");
  assert.equal(entryHref({ path: "/\t/evil.com" }), "");
  assert.equal(entryHref({ path: "/\r\n\\evil.com" }), "");
  assert.equal(entryHref({ path: "/\\local.cms.invalid/valid" }), "/\\local.cms.invalid/valid");
  assert.equal(entryHref({ path: "/content\\segment" }, { locale: "zh-cn", localePrefixed: true }), "/zh-cn/content\\segment");
  assert.equal(publicHref("/\\evil.com"), "");
  assert.equal(publicHref(""), "");
  assert.equal(publicHref("javascript:alert(1)"), "");
  assert.equal(publicHref("/_/public/storage/content?deliveryPath=a"), "/_/public/storage/content?deliveryPath=a");
  assert.equal(publicHref("https://cdn.example/a.jpg"), "https://cdn.example/a.jpg");
  assert.equal(publicHref("https://cdn.example/a.jpg\r\nSet-Cookie: a=1"), "");
  assert.equal(richTextHtml([
    { type: "paragraph", content: [{ type: "link", href: "/\\evil.com", content: [{ type: "text", text: "\u8df3\u8f6c", styles: {} }] }] },
    { type: "image", props: { url: "/\\evil.com", name: "\u56fe" } },
  ]), "<p>\u8df3\u8f6c</p>");
  assert.equal(richTextHtml([
    { type: "paragraph", content: [{ type: "link", href: "https://bank.com@evil.com", content: [{ type: "text", text: "\u94f6\u884c", styles: {} }] }] },
  ]), "<p>\u94f6\u884c</p>");
  assert.equal(richTextHtml([
    { type: "paragraph", content: [{ type: "link", href: "http://example.com/a", content: [{ type: "text", text: "\u7ad9", styles: {} }] }] },
  ]), '<p><a href="https://example.com/a">\u7ad9</a></p>');
  assert.equal(richTextHtml([
    { type: "heading", props: { level: 1 }, content: [{ type: "text", text: "\u6807\u9898" }] },
    { type: "heading", props: { level: 2 }, content: [{ type: "text", text: "\u526f\u6807\u9898" }] },
    { type: "heading", props: { level: 4 }, content: [{ type: "text", text: "\u8282" }] },
    { type: "heading", props: { level: 3 }, content: [{ type: "text", text: "\u56de" }] },
  ]), '<h2 data-rich-heading="1">\u6807\u9898</h2><h2 data-rich-heading="2">\u526f\u6807\u9898</h2><h3 data-rich-heading="4">\u8282</h3><h3 data-rich-heading="3">\u56de</h3>');
  assert.equal(richTextHtml([
    { type: "file", props: { url: "/_/public/storage/content?deliveryPath=a" }, content: [{ type: "text", text: "\u6587\u4ef6", styles: {} }] },
    { type: "file", props: { url: "/notes.txt" }, content: [{ type: "text", text: "\u8bf4\u660e", styles: {} }] },
  ], { locale: "zh-cn", localePrefixed: true } as never), '<a class="wu-file" href="/_/public/storage/content?deliveryPath=a"><span class="wu-file_mark"></span><span class="wu-file_text"><span class="wu-file_name">\u6587\u4ef6</span></span></a><a class="wu-file" href="/zh-cn/notes.txt"><span class="wu-file_mark">TXT</span><span class="wu-file_text"><span class="wu-file_name">\u8bf4\u660e</span></span></a>');
  assert.equal(localeHref("https://example.com", { locale: "zh-cn", localePrefixed: true }), "https://example.com");
  assert.equal(richTextHtml({
    content: [{ type: "paragraph", content: [{ type: "link", href: "/about", content: [{ type: "text", text: "\u5173\u4e8e", styles: {} }] }] }],
  }, { locale: "zh-cn", localePrefixed: true } as never), '<p><a href="/zh-cn/about">\u5173\u4e8e</a></p>');
  const previewTicket = "11111111-1111-4111-8111-111111111111";
  assert.equal(richTextHtml([
    { type: "paragraph", content: [{ type: "link", href: "/about", content: [{ type: "text", text: "\u5173\u4e8e", styles: {} }] }] },
    { type: "image", props: { url: "https://cdn.example/a.jpg", name: "\u56fe" } },
    { type: "video", props: { url: "https://cdn.example/a.mp4" } },
  ], { previewTicket } as never, { pageUrl: "https://example.com/page" }), `<p><a href="/about?ticket=${previewTicket}">\u5173\u4e8e</a></p><figure><img src="https://cdn.example/a.jpg" alt="\u56fe" decoding="async" loading="lazy"></figure><video controls preload="metadata"><source src="https://cdn.example/a.mp4"></video>`);
  assert.equal(richTextHtml({
    content: [{ type: "paragraph", content: [{ content: [{ type: "link", href: "/about", content: [{ type: "text", text: "\u5173\u4e8e", styles: {} }] }] }] }],
  }, { locale: "zh-cn", localePrefixed: true } as never), '');
  const copy = { description: "\u4f7f\u7528 Cookie", acceptAll: "\u540c\u610f" };
  const consent = consentBar(decided({
    ...payload,
    consent: {
      enabled: true,
      display: { mode: "always" },
      maxAgeDays: 30,
      consentPolicy: { reference: "module.article", id: "post-1" },
    },
  } as PagePayload), copy);
  assert.equal(consent?.accept, "\u540c\u610f");
  assert.equal(consent?.reject, "");
  assert.equal(consent?.maxAgeDays, 30);
  assert.equal(consentBar(decided({ ...payload, consent: { enabled: true, display: { mode: "always" } } } as PagePayload), { description: "\u4f7f\u7528 Cookie" })?.maxAgeDays, 0);
  assert.deepEqual(consent?.policies, [{ href: "/posts/hello", title: "Privacy policy" }]);
  assert.deepEqual(consentBar(decided({
    ...payload,
    consent: {
      enabled: true,
      display: { mode: "always" },
      consentPolicy: { reference: "module.article", id: "post-1" },
    },
  } as PagePayload), { ...copy, consentPolicyTitle: "\u9690\u79c1\u653f\u7b56" })?.policies, [{ href: "/posts/hello", title: "\u9690\u79c1\u653f\u7b56" }]);
  assert.equal(consentBar(decided({ ...payload, consent: { enabled: true, display: { mode: "never" } } } as PagePayload), { description: "\u9690\u85cf", acceptAll: "\u540c\u610f" })?.accept, "\u540c\u610f");
  assert.equal(consentBar(decided({ ...payload, consent: { enabled: true, display: { mode: "never" } } } as PagePayload, { country: "US" }), { description: "\u9690\u85cf", acceptAll: "\u540c\u610f" }), undefined);
  assert.equal(consentBar(decided({ ...payload, consent: { enabled: true, display: { mode: "never" } } } as PagePayload, { country: "DE" }), { description: "\u9690\u85cf", acceptAll: "\u540c\u610f" })?.accept, "\u540c\u610f");
  const regions = {
    enabled: true,
    display: { mode: "regions", countryCodes: ["de"], regionCodes: ["us-ca"], unknownRegion: "hide" },
  };
  const regional = { ...payload, consent: regions } as PagePayload;
  assert.equal(consentBar(decided(regional), copy)?.accept, "\u540c\u610f");
  assert.equal(consentBar(decided(regional, { country: "" }), copy)?.accept, "\u540c\u610f");
  assert.equal(consentBar(decided(regional, { country: "XX" }), copy)?.accept, "\u540c\u610f");
  assert.equal(consentBar(decided(regional, { country: "fr" }), copy)?.accept, "\u540c\u610f");
  assert.equal(consentBar(decided(regional, { country: "us", region: "NY" }), copy), undefined);
  assert.equal(consentBar(decided(regional, { country: "CH" }), copy)?.accept, "\u540c\u610f");
  assert.equal(consentBar(decided(regional, { country: "CA", region: "QC" }), copy)?.accept, "\u540c\u610f");
  assert.equal(consentBar(decided(regional, { country: "CA", region: "ON" }), copy), undefined);
  assert.equal(consentBar(decided(regional, { country: "de" }), copy)?.accept, "\u540c\u610f");
  assert.equal(consentBar(decided(regional, { country: "US", region: "CA" }), copy), undefined);
  assert.equal(consentBar(decided({ ...payload, consent: { ...regions, display: { ...regions.display, unknownRegion: "show" } } } as PagePayload), copy)?.accept, "\u540c\u610f");
  assert.deepEqual(visitorPlaceFromGeo({ countryCode: "us", regionCode: "ca" }), { country: "US", region: "CA" });
  assert.deepEqual(visitorPlaceFromGeo({ countryCode: "XX", isEuCountry: false }), { country: "", region: "" });
  assert.deepEqual(visitorPlaceFromGeo({ countryCode: "US", isEuCountry: true }), { country: "US", region: "", eu: true });
  assert.equal(consentVisitMode("US"), "open");
  assert.equal(consentVisitMode("DE"), "opt-in");
  assert.equal(consentVisitMode("GB"), "opt-in");
  assert.equal(consentVisitMode("NO"), "opt-in");
  assert.equal(consentVisitMode("RE"), "opt-in");
  assert.equal(consentVisitMode("CH"), "opt-out");
  assert.equal(consentVisitMode("CN"), "opt-in");
  assert.equal(consentVisitMode("KR"), "opt-in");
  assert.equal(consentVisitMode("BR"), "open");
  assert.equal(consentVisitMode("CA", false, "ON"), "open");
  assert.equal(consentVisitMode("CA", false, "QC"), "opt-in");
  assert.equal(consentVisitMode("CA", false, ""), "opt-in");
  assert.equal(analyticsCollectAllowed({ country: "CH" }, true, 2, undefined), true);
  assert.equal(analyticsCollectAllowed({ country: "CH" }, false, 0, undefined), false);
  assert.equal(normalizeAnalyticsRegion("zh", analyticsCountry("CH")), "CH-ZH");
  assert.equal(normalizeAnalyticsRegion("CA-QC", analyticsCountry("CA")), "CA-QC");
  assert.equal(normalizeAnalyticsRegion("CA", analyticsCountry("US")), "US-CA");
  assert.equal(normalizeAnalyticsRegion("", analyticsCountry("US")), "unknown");
  assert.equal(normalizeAnalyticsRegion("ZH", analyticsCountry("XX")), "unknown");
  assert.deepEqual(analyticsConsentRecord(2, true), { v: 2, analytics: true });
  assert.deepEqual(analyticsConsentRecord(2, false), { v: 2, analytics: false });
  assert.equal(analyticsConsentRefused(JSON.stringify(analyticsConsentRecord(2, false)), 2), true);
  assert.equal(analyticsConsentRefused(JSON.stringify(analyticsConsentRecord(2, true)), 2), false);
  assert.equal(analyticsConsentRefused(JSON.stringify(analyticsConsentRecord(1, false)), 2), false);
  const refusedRecord = JSON.stringify(analyticsConsentRecord(2, false));
  assert.match(refusedVisitorSetCookie(refusedRecord, '<html data-consent-version="2">', false) ?? "", /^wu_a=; Path=\/; Max-Age=0;/);
  assert.match(refusedVisitorSetCookie(refusedRecord, '<html data-consent-version="2">', true) ?? "", /; Secure$/);
  assert.equal(refusedVisitorSetCookie(refusedRecord, '<html data-analytics-consent="exempt" data-consent-version="1">', false), undefined);
  assert.match(refusedVisitorSetCookie(refusedRecord, '<html data-analytics-consent="required" data-consent-version="1">', false) ?? "", /^wu_a=; Path=\/; Max-Age=0;/);
  assert.equal(refusedVisitorSetCookie(JSON.stringify(analyticsConsentRecord(2, true)), '<html data-consent-version="2">', true), undefined);
  assert.equal(analyticsCollectAllowed({ country: "CN" }, true, 2, undefined), false);
  assert.equal(analyticsCollectAllowed({ country: "CA", region: "QC" }, true, 2, undefined), false);
  assert.equal(analyticsCollectAllowed({ country: "CA", region: "ON" }, true, 2, undefined), true);
  assert.equal(consentVisitMode(""), "opt-in");
  assert.equal(consentVisitMode("XX"), "opt-in");
  assert.equal(consentVisitMode("US", true), "opt-in");
  assert.equal(analyticsCollectAllowed({ country: "US" }, true, 2, undefined), true);
  assert.equal(analyticsCollectAllowed({ country: "DE" }, true, 2, undefined), false);
  assert.equal(analyticsCollectAllowed({ country: "DE" }, false, 0, undefined), false);
  assert.equal(analyticsCollectAllowed({ country: "DE" }, true, 2, JSON.stringify(analyticsConsentRecord(2, true))), true);
  assert.equal(analyticsCollectAllowed({ country: "US" }, true, 2, JSON.stringify(analyticsConsentRecord(2, false))), false);
  assert.equal(visitorConsentCookie({ version: 2 }, consentVisit({ country: "US" }, 2), undefined), "custom.2.analytics");
  assert.equal(visitorConsentCookie({ version: 2 }, consentVisit({ country: "CH" }, 2), undefined), "custom.2.analytics");
  assert.equal(visitorConsentCookie({ version: 2 }, consentVisit({ country: "DE" }, 2), undefined), undefined);
  assert.equal(visitorConsentCookie({ version: 2 }, consentVisit({ country: "US" }, 2), "necessary.2"), "necessary.2");
  assert.equal(visitorConsentCookie({ version: 2 }, consentVisit({ country: "US" }, 2), "custom.2.marketing"), "custom.2.marketing");
  assert.equal(visitorConsentCookie({ version: 2 }, consentVisit({ country: "US", eu: true }, 2), undefined), undefined);
  assert.equal(visitorConsentCookie(null, consentVisit({ country: "US" }, 0), undefined), undefined);
  const exemptCookie = visitorConsentCookie({ version: 2 }, consentVisit({ country: "US" }, 2), undefined);
  assert.equal(cmsConsentClient({ version: 2 }, exemptCookie).mode.analytics_storage, "granted");
  assert.equal(cmsConsentClient({ version: 2 }, exemptCookie).mode.ad_storage, "denied");
  assert.equal(cmsConsentClient({ version: 2 }, visitorConsentCookie({ version: 2 }, consentVisit({ country: "DE" }, 2), undefined)).mode.analytics_storage, "denied");
  const gated = [{ requiredConsent: ["analytics"], snippets: [{ placement: "head-end", code: "ga" }], subscriptions: [] }];
  assert.equal(resolveDocumentInjections(gated, exemptCookie, 2).snippetsByPlacement["head-end"][0]?.code, "ga");
  assert.equal(resolveDocumentInjections(gated, visitorConsentCookie({ version: 2 }, consentVisit({ country: "DE" }, 2), undefined), 2).snippetsByPlacement["head-end"].length, 0);
  const regionalBook = {
    ...mockPage(),
    consentVisit: undefined,
    kind: "page",
    entry: { id: "", fields: {} },
    analytics: { enabled: true, consent: "required" },
    consent: { enabled: true, version: 2, display: { mode: "regions", countryCodes: ["de"], unknownRegion: "hide" } },
  } as const;
  const placed = (country: string, eu = false) => {
    const request = new Request("https://blog.example/");
    Object.defineProperty(request, "cf", { value: { country, ...(eu ? { isEUCountry: true } : {}) } });
    return request;
  };
  assert.equal(documentRootAttributes(regionalBook)["data-analytics-consent"], undefined);
  assert.equal(documentRootAttributes(decided(regionalBook, { country: "US" }))["data-analytics-consent"], "exempt");
  assert.equal(documentRootAttributes(decided(regionalBook, { country: "DE" }))["data-analytics-consent"], "required");
  assert.equal(documentRootAttributes(decided(regionalBook, { country: "FR" }))["data-analytics-consent"], "required");
  assert.equal(documentRootAttributes(decided(regionalBook, { country: "CH" }))["data-analytics-consent"], "exempt");
  assert.equal(documentRootAttributes(decided({ ...regionalBook, consent: null }, { country: "CH" }))["data-analytics-consent"], "required");
  assert.equal(documentRootAttributes(decided(regionalBook, { country: "CA", region: "QC" }))["data-analytics-consent"], "required");
  assert.equal(documentRootAttributes(decided(regionalBook, { country: "CA", region: "ON" }))["data-analytics-consent"], "exempt");
  assert.equal(documentRootAttributes(decided(regionalBook, { country: "US", eu: true }))["data-analytics-consent"], "required");
  assert.equal(documentRootAttributes(decided(regionalBook, { country: "US" }), placed("DE"))["data-analytics-consent"], "exempt");
  assert.equal(documentRootAttributes(decided({ ...regionalBook, consent: { version: 2 } }, { country: "US" }))["data-analytics-consent"], "exempt");
  assert.equal(documentRootAttributes(decided({ ...regionalBook, analytics: { enabled: true, consent: "exempt" }, consent: { enabled: false } }, { country: "US" }))["data-analytics-consent"], "exempt");
  assert.equal(documentRootAttributes(decided({ ...regionalBook, analytics: { enabled: true, consent: "exempt" }, consent: { enabled: false } }, { country: "DE" }))["data-analytics-consent"], "required");
  assert.equal(grantedConsent("all.2", 2).has("analytics"), true);
  assert.equal(grantedConsent("necessary.2", 2).has("analytics"), false);
  assert.equal(grantedConsent("analytics", 2).has("analytics"), false);
  assert.equal(grantedConsent("all.1", 2).has("analytics"), false);
  assert.equal(consentChoice("all", 1), undefined);
  assert.equal(consentChoice("all.1", 2), undefined);
  assert.equal(consentChoice("all.2", 2), "all");
  assert.equal(consentChoice("all.02", 2), "all");
  assert.equal(consentCacheToken("all.02"), "all.2");
  assert.equal(consentCacheToken("all.9", 2), "");
  assert.equal(consentCacheToken(`all.${"1".repeat(40)}`), "");
  assert.equal(consentChoice("necessary.2", 2), "necessary");
  assert.equal(consentChoice("all.0", 0), undefined);
  assert.equal(grantedConsent("all.0", 0).size, 0);
  assert.equal(consentChoice("custom.2.analytics+marketing", 2), "custom");
  assert.equal(grantedConsent("custom.2.analytics+marketing", 2).has("analytics"), true);
  assert.equal(grantedConsent("custom.2.analytics+marketing", 2).has("preferences"), false);
  assert.equal(consentChoice("custom.2.not-a-purpose", 2), undefined);
  assert.equal(consentChoiceValue(2, ["marketing", "analytics", "preferences", "saleOfData"]), "all.2");
  assert.equal(consentChoiceValue(2, []), "necessary.2");
  assert.equal(consentChoiceValue(2, ["marketing", "analytics"]), "custom.2.analytics+marketing");
  assert.equal(visitorAnalyticsAllowed({ preview: true, enabled: true, consent: "exempt", choice: "all" }), false);
  assert.equal(visitorAnalyticsAllowed({ preview: false, enabled: true, consent: "required", choice: undefined }), false);
  assert.equal(visitorAnalyticsAllowed({ preview: false, enabled: true, consent: "required", choice: "all" }), true);
  assert.equal(visitorAnalyticsAllowed({ preview: false, enabled: true, consent: "exempt", choice: "necessary" }), false);
  assert.equal(visitorAnalyticsAllowed({ preview: false, enabled: true, consent: "exempt", choice: undefined }), true);
  assert.equal(visitorAnalyticsAllowed({ preview: false, enabled: false, consent: "exempt", choice: "all" }), false);
  assert.equal(visitorAnalyticsChoice("custom.2.analytics+marketing", 2), "all");
  assert.equal(visitorAnalyticsChoice("custom.2.marketing", 2), "necessary");
  assert.equal(visitorAnalyticsChoice("all.2", 2), "all");
  assert.equal(visitorAnalyticsChoice("necessary.2", 2), "necessary");
  assert.equal(visitorAnalyticsChoice("all.1", 2), undefined);
  assert.deepEqual(consentButtonDecision("necessary", 2, ["analytics"]), { choice: "necessary.2", analytics: false });
  assert.deepEqual(consentButtonDecision("all", 2, []), { choice: "all.2", analytics: true });
  assert.deepEqual(consentButtonDecision("all", 2, ["marketing"]), { choice: "custom.2.marketing", analytics: false });
  assert.deepEqual(consentButtonDecision("all", 2, ["analytics", "marketing"]), { choice: "custom.2.analytics+marketing", analytics: true });
  const consentRecord = JSON.parse(createRequestCookies(new Headers({ cookie: `${analyticsConsentCookieName}=${analyticsConsentCookie(2, true)}` }), "development").cookie.get(analyticsConsentCookieName) ?? "");
  assert.equal(consentRecord.v, 2);
  assert.equal(consentRecord.analytics, true);
  const head = seoHead({
    ...payload,
    locale: { code: "zh-cn", og: "zh_CN", prefixed: false },
    site: { id: "site", fields: { title: "\u7ad9\u70b9" } },
    entry: { id: "current", fields: { title: "\u6587\u7ae0\u6807\u9898", description: "\u6458\u8981" } },
    seo: {
      title: "{{page.fields.title}}",
      description: "{{page.fields.description}}",
      robots: { robots: ["index", "follow"] },
      canonical: "https://blog.example/posts/hello",
      icons: [{ rel: "icon", href: "{{site.fields.seo_favicon | image_url}}" }, { rel: "icon", href: "https://cdn.example/favicon.ico", sizes: "any" }],
      openGraph: {
        type: "article",
        title: "{{page.fields.title}}",
        images: [{ url: "{{site.fields.seo_share_image | image_url}}", alt: "\u5c01\u9762" }],
      },
      twitter: { card: "summary_large_image", image: { url: "https://cdn.example/share.jpg", alt: "{{site.fields.seo_share_image | image_alt}}" } },
      jsonLd: [{ "@type": "WebPage" }],
    },
  } as PagePayload);
  assert.equal(head.title, "\u6587\u7ae0\u6807\u9898");
  assert.equal(head.description, "\u6458\u8981");
  assert.equal(head.keywords, "");
  assert.equal(seoHead({
    ...payload,
    seo: { keywords: "{{ seo.fields.keywords | keywords }}" },
    seoFields: { keywords: "\u80f6\u5e26\uff0c \u80f6\u5e26; widget" },
  } as PagePayload).keywords, "\u80f6\u5e26, widget");
  assert.equal(seoHead({
    ...payload,
    seo: { keywords: "from-recipe" },
    seoFields: { keywords: "from-fields" },
  } as PagePayload).keywords, "from-recipe");
  assert.equal(seoHead({
    ...payload,
    seo: {},
    seoFields: { keywords: "only-stored" },
  } as PagePayload).keywords, "only-stored");
  const siteDefault = seoHead({
    ...payload,
    site: { id: "site", fields: { seo_title: "\u9ed8\u8ba4\u6807\u9898", title: "\u7ad9\u70b9", seo_description: "\u9ed8\u8ba4\u63cf\u8ff0", description: "\u7ad9\u70b9\u63cf\u8ff0" } },
    entry: { id: "current", fields: {} },
    seo: { title: "{{page.fields.title}}", description: "{{page.fields.description}}" },
  } as PagePayload);
  assert.equal(siteDefault.title, "\u7ad9\u70b9");
  assert.equal(siteDefault.description, "\u7ad9\u70b9\u63cf\u8ff0");
  const moduleDefault = seoHead({
    ...payload,
    site: { id: "site", fields: { seo_title: "\u9ed8\u8ba4\u6807\u9898", title: "\u7ad9\u70b9", seo_description: "\u9ed8\u8ba4\u63cf\u8ff0", description: "\u7ad9\u70b9\u63cf\u8ff0" } },
    module: { id: "module", key: "product", name: "Product", routePrefix: "/product", fields: { seo_title: "\u4ea7\u54c1", seo_description: "\u4ea7\u54c1\u8bf4\u660e" } },
    entry: { id: "current", fields: {} },
    seo: { title: "{{ site.fields.seo_title }}", description: "{{ site.fields.seo_description }}" },
  } as PagePayload);
  assert.equal(moduleDefault.title, "\u9ed8\u8ba4\u6807\u9898");
  assert.equal(moduleDefault.description, "\u9ed8\u8ba4\u63cf\u8ff0");
  const pageSeo = seoHead({
    ...payload,
    site: { id: "site", fields: { seo_title: "\u9ed8\u8ba4\u6807\u9898", title: "\u7ad9\u70b9", seo_description: "\u9ed8\u8ba4\u63cf\u8ff0", description: "\u7ad9\u70b9\u63cf\u8ff0" } },
    module: { id: "module", key: "product", name: "Product", routePrefix: "/product", fields: { seo_title: "\u4ea7\u54c1", seo_description: "\u4ea7\u54c1\u8bf4\u660e" } },
    entry: { id: "current", fields: { title: "\u53ef\u89c1\u6807\u9898", description: "\u6b63\u6587\u6458\u8981", seo_title: "\u8fd9\u53f0\u673a\u5668", seo_description: "\u8be2\u76d8\u9875" } },
    seo: { title: "{{ site.fields.seo_title }}", description: "{{ site.fields.seo_description }}" },
  } as PagePayload);
  assert.equal(pageSeo.title, "\u9ed8\u8ba4\u6807\u9898");
  assert.equal(pageSeo.description, "\u9ed8\u8ba4\u63cf\u8ff0");
  assert.equal(seoHead({ ...payload, site: { id: "site", fields: { title: "\u7ad9\u70b9", description: "\u7ad9\u70b9\u63cf\u8ff0" } }, entry: { id: "current", fields: {} }, seo: {} } as PagePayload).title, "\u7ad9\u70b9");
  assert.equal(seoHead({ ...payload, site: { id: "site", fields: { title: "\u7ad9\u70b9", description: "\u7ad9\u70b9\u63cf\u8ff0" } }, entry: { id: "current", fields: {} }, seo: {} } as PagePayload).description, "\u7ad9\u70b9\u63cf\u8ff0");
  assert.equal(head.robots, "index, follow");
  assert.equal(head.canonical, "https://blog.example/posts/hello");
  const local = seoHead({ ...payload, seo: {}, route: { baseUrl: "http://localhost", path: "/", url: "http://localhost/", canonical: "http://localhost/" } } as PagePayload);
  assert.equal(local.canonical, "http://localhost/");
  assert.equal(local.meta.find((item) => item.property === "og:url")?.content, "http://localhost/");
  assert.equal(seoHead({ ...payload, seo: {}, route: { baseUrl: "https://example.com", path: "/", url: "https://example.com/", canonical: "http://evil.example/" } } as PagePayload).canonical, "");
  assert.equal(seoHead({ ...payload, locale: { code: "en", og: "en", prefixed: false }, seo: { canonical: "/posts/hello" } } as PagePayload).meta.find((item) => item.property === "og:locale")?.content, "en");
  const prefixedHead = seoHead({ ...payload, locale: { code: "zh-cn", og: "zh_CN", prefixed: true }, seo: { canonical: "/posts/hello", openGraph: { url: "/posts/hello" } } } as PagePayload);
  assert.equal(prefixedHead.canonical, "");
  assert.equal(prefixedHead.meta.find((item) => item.property === "og:url"), undefined);
  assert.equal(seoHead({ ...payload, seo: { canonical: "https://blog.example/posts/hello#section" }, route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/posts/hello", canonical: "https://blog.example/posts/hello" } } as PagePayload).canonical, "https://blog.example/posts/hello");
  assert.deepEqual(head.icons, [{ rel: "icon", href: "https://cdn.example/favicon.ico", sizes: "any" }]);
  assert.deepEqual(head.meta, [
    { property: "og:type", content: "article" },
    { property: "og:title", content: "\u6587\u7ae0\u6807\u9898" },
    { property: "og:description", content: "\u6458\u8981" },
    { property: "og:url", content: "https://blog.example/posts/hello" },
    { property: "og:site_name", content: "\u7ad9\u70b9" },
    { property: "og:locale", content: "zh_CN" },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: "\u6587\u7ae0\u6807\u9898" },
    { name: "twitter:description", content: "\u6458\u8981" },
    { name: "twitter:image", content: "https://cdn.example/share.jpg" },
  ]);
  assert.deepEqual(JSON.parse(head.jsonLd[0] ?? "{}"), {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: "\u6587\u7ae0\u6807\u9898",
    url: "https://blog.example/posts/hello",
    inLanguage: "zh-CN",
  });
  const indexed = seoHead({
    ...payload,
    locale: { code: "en", og: "en", prefixed: false },
    site: { id: "site", defaultLocale: "en", supportedLocales: ["en", "zh-cn"], fields: { title: "\u7ad9\u70b9", seo_title: "\u7ad9\u70b9", seo_description: "\u7ad9\u70b9\u63cf\u8ff0", description: "\u7ad9\u70b9\u63cf\u8ff0" } },
    domain: { id: "domain", host: "blog.example", defaultLocale: "en" },
    module: { id: "module", key: "page", name: "Page", routePrefix: "", fields: {} },
    entry: { id: "current", fields: { title: "\u6587\u7ae0\u6807\u9898", description: "\u8fd9\u4e00\u9875\u7684\u6458\u8981" } },
    route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/posts/hello", canonical: "https://blog.example/posts/hello" },
    seo: {
      title: "{{ entry.fields.title | append_site_title: site.fields.title }}",
      description: "{{ entry.fields.description | default: site.fields.description }}",
      robots: { robots: ["index", "follow"] },
      canonical: "/posts/hello",
      jsonLd: [{ "@type": "Article" }],
    },
    preview: true,
  } as PagePayload);
  assert.equal(indexed.title, "\u6587\u7ae0\u6807\u9898 | \u7ad9\u70b9");
  const branded = seoHead({
    ...payload,
    locale: { code: "en", og: "en", prefixed: false },
    site: { id: "site", defaultLocale: "en", supportedLocales: ["en", "zh-cn"], fields: { title: "\u7ad9\u70b9", seo_title: "\u7ad9\u70b9", seo_description: "\u7ad9\u70b9\u63cf\u8ff0", description: "\u7ad9\u70b9\u63cf\u8ff0" } },
    domain: { id: "domain", host: "blog.example", defaultLocale: "en" },
    module: { id: "module", key: "page", name: "Page", routePrefix: "", fields: {} },
    entry: { id: "current", fields: { title: "\u641c\u7d22\u6807\u9898 | \u7ad9\u70b9", description: "\u8fd9\u4e00\u9875\u7684\u6458\u8981" } },
    route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/posts/hello", canonical: "https://blog.example/posts/hello" },
    seo: { title: "{{ entry.fields.title }}" },
  } as PagePayload);
  assert.equal(branded.title, "\u641c\u7d22\u6807\u9898 | \u7ad9\u70b9");
  assert.equal(indexed.description, "\u8fd9\u4e00\u9875\u7684\u6458\u8981");
  assert.equal(indexed.canonical, "https://blog.example/posts/hello");
  assert.equal(indexed.robots, "noindex, follow");
  const localeNoindex = seoHead({
    ...payload,
    locale: { code: "zh-cn", og: "zh_CN", prefixed: true },
    site: { id: "site", defaultLocale: "en", supportedLocales: ["en", "zh-cn", "ja"], fields: { title: "\u7ad9\u70b9" } },
    domain: { id: "domain", host: "blog.example", defaultLocale: "en" },
    route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/zh-cn/posts/hello", canonical: "https://blog.example/zh-cn/posts/hello" },
    seo: {
      robots: { robots: ["index", "follow"] },
      alternates: [{ hreflang: "zh-cn", href: "https://blog.example/zh-cn/posts/hello" }],
    },
    seoNoindexLocales: ["zh-cn"],
  } as PagePayload);
  assert.equal(localeNoindex.robots, "noindex, follow");
  assert.deepEqual(localeNoindex.alternates.map((item) => item.hreflang), ["en", "ja", "x-default"]);
  assert.equal(localeNoindex.meta.some((item) => item.property === "og:locale:alternate" && item.content === "zh_CN"), false);
  assert.equal(localeNoindex.meta.some((item) => item.property === "og:locale:alternate" && item.content === "ja"), true);
  const defaultBlocked = seoHead({
    ...payload,
    locale: { code: "zh-cn", og: "zh_CN", prefixed: true },
    site: { id: "site", defaultLocale: "en", supportedLocales: ["en", "zh-cn", "ja"], fields: { title: "\u7ad9\u70b9" } },
    domain: { id: "domain", host: "blog.example", defaultLocale: "en" },
    route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/zh-cn/posts/hello", canonical: "https://blog.example/zh-cn/posts/hello" },
    seo: { robots: { robots: ["index", "follow"] } },
    seoNoindexLocales: ["en"],
  } as PagePayload);
  assert.equal(defaultBlocked.alternates.find((item) => item.hreflang === "en"), undefined);
  assert.equal(defaultBlocked.alternates.find((item) => item.hreflang === "x-default")?.href, "https://blog.example/zh-cn/posts/hello");
  const languageBlocked = seoHead({
    ...payload,
    locale: { code: "en-gb", og: "en_GB", prefixed: true },
    site: { id: "site", defaultLocale: "en", supportedLocales: ["en", "en-gb", "en-us"], fields: { title: "\u7ad9\u70b9" } },
    domain: { id: "domain", host: "blog.example", defaultLocale: "en" },
    route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/en-gb/posts/hello", canonical: "https://blog.example/en-gb/posts/hello" },
    seo: { robots: { robots: ["index", "follow"] } },
    seoNoindexLocales: ["en"],
  } as PagePayload);
  assert.equal(languageBlocked.alternates.find((item) => item.hreflang === "en"), undefined);
  assert.deepEqual(languageBlocked.alternates.map((item) => item.hreflang), ["en-GB", "en-US", "x-default"]);
  const domainBlocked = seoHead({
    ...payload,
    locale: { code: "en", og: "en", prefixed: true },
    site: { id: "site", defaultLocale: "en", supportedLocales: ["en", "zh-cn", "ja"], fields: { title: "\u7ad9\u70b9" } },
    domain: { id: "domain", host: "blog.example", defaultLocale: "zh-cn" },
    route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/en/posts/hello", canonical: "https://blog.example/en/posts/hello" },
    seo: { robots: { robots: ["index", "follow"] } },
    seoNoindexLocales: ["zh-cn"],
  } as PagePayload);
  assert.equal(domainBlocked.alternates.find((item) => item.hreflang === "zh-CN"), undefined);
  assert.equal(domainBlocked.alternates.find((item) => item.hreflang === "en")?.href, "https://blog.example/en/posts/hello");
  assert.equal(domainBlocked.alternates.find((item) => item.hreflang === "ja")?.href, "https://blog.example/ja/posts/hello");
  assert.equal(domainBlocked.alternates.find((item) => item.hreflang === "x-default")?.href, "https://blog.example/en/posts/hello");
  const oneLeft = seoHead({
    ...payload,
    locale: { code: "en", og: "en", prefixed: false },
    site: { id: "site", defaultLocale: "en", supportedLocales: ["en", "zh-cn"], fields: { title: "\u7ad9\u70b9" } },
    domain: { id: "domain", host: "blog.example", defaultLocale: "en" },
    route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/posts/hello", canonical: "https://blog.example/posts/hello" },
    seo: { robots: { robots: ["index", "follow"] } },
    seoNoindexLocales: ["zh-cn"],
  } as PagePayload);
  assert.equal(oneLeft.robots, "index, follow");
  assert.deepEqual(oneLeft.alternates.map((item) => item.hreflang), ["en", "x-default"]);
  assert.equal(oneLeft.alternates.find((item) => item.hreflang === "x-default")?.href, "https://blog.example/posts/hello");
  const allBlocked = seoHead({
    ...payload,
    locale: { code: "en", og: "en", prefixed: false },
    site: { id: "site", defaultLocale: "en", supportedLocales: ["en", "zh-cn"], fields: { title: "\u7ad9\u70b9" } },
    domain: { id: "domain", host: "blog.example", defaultLocale: "en" },
    route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/posts/hello", canonical: "https://blog.example/posts/hello" },
    seo: {
      robots: { robots: ["index", "follow"] },
      alternates: [
        { hreflang: "en", href: "https://blog.example/posts/hello" },
        { hreflang: "x-default", href: "https://blog.example/posts/hello" },
      ],
    },
    seoNoindexLocales: ["en", "zh-cn"],
  } as PagePayload);
  assert.equal(allBlocked.robots, "noindex, follow");
  assert.deepEqual(allBlocked.alternates, []);
  const pageNoindex = seoHead({
    ...payload,
    locale: { code: "en", og: "en", prefixed: false },
    site: { id: "site", defaultLocale: "en", supportedLocales: ["en", "zh-cn", "ja"], fields: { title: "\u7ad9\u70b9" } },
    domain: { id: "domain", host: "blog.example", defaultLocale: "en" },
    route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/posts/hello", canonical: "https://blog.example/posts/hello" },
    seo: {
      robots: { robots: ["index", "follow"] },
      alternates: [{ hreflang: "en", href: "https://blog.example/posts/hello" }],
    },
    seoNoindex: true,
  } as PagePayload);
  assert.equal(pageNoindex.robots, "noindex, follow");
  assert.deepEqual(pageNoindex.alternates, []);
  assert.equal(pageNoindex.meta.some((item) => item.property === "og:locale:alternate"), false);
  assert.deepEqual(indexed.alternates.map((item) => item.hreflang), ["en", "zh-CN", "x-default"]);
  assert.equal(indexed.alternates.find((item) => item.hreflang === "zh-CN")?.href, "https://blog.example/zh-cn/posts/hello");
  assert.equal(indexed.alternates.find((item) => item.hreflang === "x-default")?.href, "https://blog.example/posts/hello");
  assert.equal(JSON.parse(indexed.jsonLd[0] ?? "{}")["@context"], "https://schema.org");
  assert.equal(JSON.parse(indexed.jsonLd[0] ?? "{}").headline, "\u6587\u7ae0\u6807\u9898 | \u7ad9\u70b9");
  const home = seoHead({
    ...payload,
    site: { id: "site", fields: { title: "\u7ad9\u70b9" } },
    route: { baseUrl: "https://blog.example", path: "/", url: "https://blog.example/", canonical: "https://blog.example/" },
    seo: {},
  } as PagePayload);
  assert.equal(JSON.parse(home.jsonLd[1] ?? "{}")["@type"], "WebSite");
  assert.equal(JSON.parse(home.jsonLd[1] ?? "{}").name, "\u7ad9\u70b9");
  assert.equal(JSON.parse(home.jsonLd[1] ?? "{}").alternateName, "blog.example");
  assert.equal(JSON.parse(home.jsonLd[1] ?? "{}").url, "https://blog.example/");
  const prefixedHome = seoHead({
    ...payload,
    locale: { code: "zh-cn", og: "zh_CN", prefixed: true },
    site: { id: "site", fields: { title: "\u7ad9\u70b9" } },
    route: { baseUrl: "https://blog.example", path: "/", url: "https://blog.example/zh-cn", canonical: "https://blog.example/zh-cn" },
    seo: {},
  } as PagePayload);
  assert.equal(prefixedHome.jsonLd.some((block) => JSON.parse(block)["@type"] === "WebSite"), false);
  const articleOrganization = seoHead({
    ...payload,
    site: { id: "site", fields: { title: "\u7ad9\u70b9" } },
    route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/posts/hello", canonical: "https://blog.example/posts/hello" },
    seo: { jsonLd: [{ "@type": "Organization" }] },
  } as PagePayload);
  assert.equal(JSON.parse(articleOrganization.jsonLd[0] ?? "{}").url, undefined);
  const relativeImage = seoHead({
    ...payload,
    route: { path: "/posts/hello", url: "/posts/hello", canonical: "/posts/hello" },
    seo: { openGraph: { images: [{ url: "/cover.jpg", alt: "\u5c01\u9762" }] } },
  } as PagePayload);
  assert.equal(relativeImage.meta.find((item) => item.property === "og:image"), undefined);
  const absoluteImage = seoHead({
    ...payload,
    route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/posts/hello", canonical: "https://blog.example/posts/hello" },
    seo: { openGraph: { images: [{ url: "/cover.jpg", alt: "\u5c01\u9762" }] } },
  } as PagePayload);
  assert.equal(absoluteImage.meta.find((item) => item.property === "og:image")?.content, "https://blog.example/cover.jpg");
  const entryImage = seoHead({
    ...payload,
    route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/posts/hello", canonical: "https://blog.example/posts/hello" },
    entry: { id: "current", fields: { image: { reference: "asset.image", id: "cover" } } },
    refs: { asset: { image: [{ id: "cover", url: "/_/cover.png", alt: "\u5c01\u9762", width: 1200, height: 675 }] } },
    seo: { jsonLd: [{ "@type": "Article" }] },
  } as PagePayload);
  assert.equal(entryImage.meta.find((item) => item.property === "og:image")?.content, "https://blog.example/_/cover.png");
  assert.equal(JSON.parse(entryImage.jsonLd[0] ?? "{}").image, "https://blog.example/_/cover.png");
  const localeImage = seoHead({
    ...payload,
    route: { baseUrl: "https://blog.example", path: "/posts/hello", url: "https://blog.example/posts/hello", canonical: "https://blog.example/posts/hello" },
    entry: { id: "current", fields: { image: { reference: "asset.image", id: "cover" } } },
    seoFields: { image: { id: "share", reference: "asset.image" } },
    refs: { asset: { image: [
      { id: "cover", url: "/_/cover.png", alt: "\u5c01\u9762", width: 1200, height: 675 },
      { id: "share", url: "/_/share.png", alt: "\u5206\u4eab", width: 1200, height: 630 },
    ] } },
    seo: { jsonLd: [{ "@type": "Article" }] },
  } as PagePayload);
  assert.equal(localeImage.meta.find((item) => item.property === "og:image")?.content, "https://blog.example/_/share.png");
  assert.equal(JSON.parse(localeImage.jsonLd[0] ?? "{}").image, "https://blog.example/_/share.png");
  const catalogProduct = seoHead({
    ...payload,
    seo: { title: "\u80f6\u5e26", jsonLd: [{ "@type": "Product", name: "\u80f6\u5e26", sku: "775" }] },
  } as PagePayload);
  assert.equal(JSON.parse(catalogProduct.jsonLd[0] ?? "{}")["@type"], "Product");
  assert.equal(JSON.parse(catalogProduct.jsonLd[0] ?? "{}").name, "\u80f6\u5e26");
  const pricedProduct = seoHead({
    ...payload,
    seo: { title: "\u80f6\u5e26", jsonLd: [{ "@type": "Product", name: "\u80f6\u5e26", offers: { "@type": "Offer", price: "1", priceCurrency: "USD" } }] },
  } as PagePayload);
  assert.equal(JSON.parse(pricedProduct.jsonLd[0] ?? "{}")["@type"], "Product");
  assert.equal(JSON.parse(pricedProduct.jsonLd[0] ?? "{}").offers.price, "1");
});

const themeKey = "theme-key-0123456789abcdef0123456789";

test("linked image alt does not repeat the visible anchor", () => {
  assert.equal(linkImageAlt("Chen Studio", ["Chen Studio", "Studio"]), "");
  assert.equal(linkImageAlt("\u6807\u5fd7", ["Chen Studio", "Studio"]), "\u6807\u5fd7");
  assert.equal(linkImageAlt("\u80f6\u5e26", ["\u80f6\u5e26"], "\u5c01\u9762"), "");
  assert.equal(linkImageAlt("\u8f66\u95f4\u7167\u7247", ["\u80f6\u5e26"], "\u5c01\u9762"), "\u8f66\u95f4\u7167\u7247");
  assert.equal(linkImageAlt("", [""], "\u5c01\u9762"), "\u5c01\u9762");
});

test("a template description is used even when it matches the site description", () => {
  const full = `${"\u4e13\u4e1a\u5f00\u53d1".repeat(40)}\u3002\u63a5\u4e0b\u6765\u7ee7\u7eed\u5199\u5b8c\u6574\u7684\u4e00\u53e5\u3002`;
  const clipped = Array.from(full).slice(0, 160).join("").trim();
  const head = seoHead({
    ...mockPage(),
    kind: "page",
    module: { ...mockPage().module, key: "page", fields: {} },
    locale: { code: "zh-cn", og: "zh_CN", prefixed: false },
    site: { id: "site", fields: { title: "\u7ad9\u70b9", description: full } },
    entry: { id: "current", fields: { description: "\u8fd9\u4e00\u9875\u81ea\u5df1\u7684\u8bf4\u660e" } },
    seo: { description: clipped },
  } as PagePayload);
  assert.equal(head.description, clipped);
});

test("image file headers report pixel size", () => {
  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(png.buffer);
  view.setUint32(16, 1448);
  view.setUint32(20, 1086);
  assert.deepEqual(imageSize(png), { width: 1448, height: 1086 });
  const gif = new Uint8Array(10);
  gif.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  const gifView = new DataView(gif.buffer);
  gifView.setUint16(6, 32, true);
  gifView.setUint16(8, 16, true);
  assert.deepEqual(imageSize(gif), { width: 32, height: 16 });
  assert.equal(imageSize(new Uint8Array([0, 1, 2, 3])), undefined);
});

test("generated placeholders do not keep a content alt", () => {
  assert.equal(presentedAlt("Studio", ""), "");
  assert.equal(presentedAlt(undefined, ""), "");
  assert.equal(presentedAlt("\u5c01\u9762", "https://cdn.example/cover.jpg"), "\u5c01\u9762");
  assert.equal(presentedAlt(undefined, "https://cdn.example/cover.jpg"), "");
});

test("cms assets render as image, media, embed, file, or link", () => {
  const page = mockPage();
  const file = (id: string, url: string, extra: Record<string, unknown> = {}) => ({
    id,
    alt: "",
    contentType: "",
    url,
    delivery: { type: "file", url },
    ...extra,
  });
  adoptQueryRefs(page, {
    asset: {
      image: [file("pic", "https://cdn.example/a.jpg", { alt: "\u5c01\u9762", contentType: "image/jpeg", width: 800, height: 600 })],
      video: [
        file("clip", "https://cdn.example/a.mp4", { alt: "Clip", contentType: "video/mp4", poster: { url: "https://cdn.example/cover.jpg" } }),
        file("yt", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", { alt: "Film", title: "Film" }),
        file("watch", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
      ],
      audio: [
        file("song", "https://cdn.example/a.mp3", { title: "Song", contentType: "audio/mpeg" }),
        file("spot", "https://open.spotify.com/embed/episode/abc123", { title: "Show" }),
      ],
      file: [
        file("pdf", "https://cdn.example/guide.pdf", { title: "Guide", contentType: "application/pdf", byteSize: 13264 }),
        file("shot", "https://cdn.example/shot.png", { contentType: "image/png", alt: "Shot" }),
      ],
      link: [file("home", "/docs", { title: "Home", remark: null })],
    },
  });
  const image = assetField(page, { reference: "asset.image", id: "pic" });
  assert.equal(image.kind, "image");
  if (image.kind === "image") {
    assert.equal(image.src, "https://cdn.example/a.jpg");
    assert.equal(image.alt, "\u5c01\u9762");
    assert.equal(image.width, 800);
    assert.equal(image.height, 600);
  }
  const clip = assetField(page, { reference: "asset.video", id: "clip" });
  assert.equal(clip.kind, "video");
  if (clip.kind === "video") {
    assert.equal(clip.contentType, "video/mp4");
    assert.equal(clip.poster, "https://cdn.example/cover.jpg");
  }
  const youtube = assetField(page, { reference: "asset.video", id: "yt" });
  assert.equal(youtube.kind, "embed");
  if (youtube.kind === "embed") {
    assert.equal(youtube.group, "video");
    assert.equal(youtube.title, "Film");
  }
  assert.equal(assetField(page, { reference: "asset.video", id: "watch" }).kind, "video");
  const song = assetField(page, { reference: "asset.audio", id: "song" });
  assert.equal(song.kind, "audio");
  if (song.kind === "audio") assert.equal(song.title, "Song");
  const spotify = assetField(page, { reference: "asset.audio", id: "spot" });
  assert.equal(spotify.kind, "embed");
  if (spotify.kind === "embed") assert.equal(spotify.group, "audio");
  assert.equal(cmsEmbedHeight("https://open.spotify.com/embed/track/11dFghVXANMlKmJXsNCbNl"), 152);
  assert.equal(cmsEmbedHeight("https://open.spotify.com/embed/episode/7makk4oTQel546B0PZlDM5"), 152);
  assert.equal(cmsEmbedHeight("https://open.spotify.com/embed/album/1DFixLWuPkv3KT3TnV35m3"), 352);
  assert.equal(cmsEmbedHeight("https://open.spotify.com/embed/playlist/37i9dQZF1DXcBWIGoYBM5M"), 352);
  assert.equal(cmsEmbedHeight("https://open.spotify.com/embed/show/4rOoJ6Egrf8K2IrywzwOMk"), 351);
  assert.equal(cmsEmbedHeight("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"), undefined);
  assert.equal(cmsEmbedFrameStyle("https://open.spotify.com/embed/track/11dFghVXANMlKmJXsNCbNl", "audio"), "height:152px;aspect-ratio:auto;background-color:transparent");
  assert.equal(cmsEmbedFrameStyle("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", "video", "width:100%"), "aspect-ratio:16 / 9;width:100%");
  assert.equal(youtubePlaybackUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  assert.equal(youtubePlaybackUrl("https://youtu.be/dQw4w9WgXcQ"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  assert.equal(youtubePlaybackUrl("https://www.youtube.com/embed/dQw4w9WgXcQ"), "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  assert.equal(youtubePlaybackUrl("dQw4w9WgXcQ"), "");
  assert.equal(cmsEmbedGroup("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"), "video");
  assert.equal(cmsEmbedGroup("https://player.vimeo.com/video/76979871"), "video");
  assert.equal(cmsEmbedGroup("https://www.dailymotion.com/embed/video/x7tgad0"), undefined);
  assert.equal(richTextHtml([
    { type: "audio", props: { url: "https://open.spotify.com/embed/track/11dFghVXANMlKmJXsNCbNl" } },
  ]), '<figure><iframe src="https://open.spotify.com/embed/track/11dFghVXANMlKmJXsNCbNl" title="audio" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen style="height:152px;aspect-ratio:auto;background-color:transparent"></iframe></figure>');
  const pdf = assetField(page, { reference: "asset.file", id: "pdf" });
  assert.equal(pdf.kind, "file");
  if (pdf.kind === "file") {
    assert.equal(pdf.title, "Guide");
    assert.equal(pdf.contentType, "application/pdf");
    assert.equal(fileTypeLabel(pdf.contentType, pdf.src), "PDF");
    assert.equal(pdf.byteSize, 13264);
    assert.equal(fileSizeLabel(13264), "13 KB");
    assert.equal(pdf.external, true);
  }
  assert.equal(fileTypeLabel("", "https://cdn.example/notes.pdf"), "PDF");
  assert.equal(fileTypeLabel("application/octet-stream", "https://cdn.example/pack.zip"), "ZIP");
  assert.equal(fileTypeLabel("application/octet-stream", "https://cdn.example/download"), "");
  const shot = assetField(page, { reference: "asset.file", id: "shot" });
  assert.equal(shot.kind, "image");
  if (shot.kind === "image") assert.equal(shot.alt, "Shot");
  const home = assetField(page, { reference: "asset.link", id: "home" });
  assert.equal(home.kind, "link");
  if (home.kind === "link") {
    assert.equal(home.src, "/docs");
    assert.equal(home.title, "Home");
    assert.equal(home.external, false);
  }
  const looseImage = assetField(page, { url: "https://cdn.example/grapefruit.jpg", contentType: "image/jpeg", alt: "Grapefruit", width: 332, height: 332 });
  assert.equal(looseImage.kind, "image");
  if (looseImage.kind === "image") {
    assert.equal(looseImage.width, 332);
    assert.equal(looseImage.height, 332);
    assert.equal(looseImage.alt, "Grapefruit");
  }
  const notes = assetField(page, { url: "https://cdn.example/notes.pdf", contentType: "application/pdf", title: "Notes" });
  assert.equal(notes.kind, "file");
  if (notes.kind === "file") assert.equal(notes.title, "Notes");
  const vimeo = assetField(page, { url: "https://player.vimeo.com/video/76979871", title: "Vimeo" });
  assert.equal(vimeo.kind, "embed");
  if (vimeo.kind === "embed") assert.equal(vimeo.group, "video");
  const soundcloud = assetField(page, { url: "https://w.soundcloud.com/player/?url=https://api.soundcloud.com/tracks/12345", title: "Track" });
  assert.equal(soundcloud.kind, "embed");
  if (soundcloud.kind === "embed") assert.equal(soundcloud.group, "audio");
  assert.equal(assetField(page, { reference: "asset.video", id: "missing" }).kind, "empty");
  assert.equal(assetField(page, null).kind, "empty");
});

test("theme compatible rewrites settings and keeps messages", () => {
  const layout = {
    settings: { "colors.warning": "#aa6600", "colors.background": "#fff" },
    messages: { "consent.title": "Hello" },
    slots: {},
  };
  const banner = {
    settings: { images: [{ buttons: [{ variant: "warning" }] }] },
    messages: { "banner.note": "Stay" },
  };
  const sources = { templates: new Map(), sections: new Map() };
  assert.equal(compatibleThemeContent("section", "missing", banner, sources), banner);
  const templateSources = { templates: new Map([["plan-a", (content: Record<string, unknown>) => ({ ...content, settings: { converted: true } })]]), sections: new Map() };
  assert.deepEqual(compatibleThemeContent("template", "plan-a.page", { settings: {}, messages: { title: "Page" } }, templateSources), { settings: { converted: true }, messages: { title: "Page" } });
  assert.equal(readCompatibleRequest({ type: "note", key: "layout", content: layout }), undefined);
  assert.deepEqual(readCompatibleRequest({ type: "layout", key: "layout", content: layout }), { type: "layout", key: "layout", content: layout });
  const messages = defineCompatible({ messages: (source) => ({ ...source, title: "Next" }) });
  const keptDocument = { settings: { a: 1 }, messages: { title: "Old" }, slots: {} };
  const renamedDocument = messages(keptDocument);
  assert.equal(renamedDocument.settings, keptDocument.settings);
  assert.deepEqual(renamedDocument.messages, { title: "Next" });
  assert.equal(renamedDocument.slots, keptDocument.slots);
  assert.equal(defineCompatible({ settings: (source) => source })(keptDocument), keptDocument);
  assert.throws(() => defineCompatible({}), /Theme compatible requires a settings or messages converter/);
});

test("a template seed can skip layout slots without changing the directory", () => {
  const seeds = [
    { instanceKey: "plan-a.page" },
    { instanceKey: "plan-a.advertisement", layout: false as const },
  ];
  assert.equal(templateRendersLayoutSlots("plan-a.page", seeds, true), true);
  assert.equal(templateRendersLayoutSlots("plan-a.advertisement", seeds, true), false);
  assert.equal(templateRendersLayoutSlots("plan-a.advertisement.k12kjf", seeds, true), false);
  assert.equal(templateRendersLayoutSlots("plan-b.product", seeds, true), true);
  assert.equal(templateRendersLayoutSlots("error", seeds, false), false);
  const errorSeed = [{ instanceKey: "error" }, { instanceKey: "plan-a.advertisement", layout: false as const }];
  assert.equal(templateRendersLayoutSlots("error", errorSeed, false), true);
  assert.equal(templateRendersLayoutSlots("plan-a.advertisement", errorSeed, true), false);
});

test("stored template keys resolve to the theme directory", () => {
  const keys = ["page", "post", "category", "error"];
  assert.equal(resolveThemeTemplateKey("post.default", keys), "post");
  assert.equal(resolveThemeTemplateKey("page.landing-page", keys), "page");
  assert.equal(resolveThemeTemplateKey("post", keys), "post");
  assert.equal(resolveThemeTemplateKey("missing.default", keys), "missing.default");
  const instances = [{ key: "post", instanceKey: "featured" }, { key: "page", instanceKey: "post" }];
  assert.equal(resolveThemeTemplateKey("featured", keys, instances), "post");
  assert.equal(resolveThemeTemplateKey("featured.k12kjf", keys, instances), "post");
  assert.equal(resolveThemeTemplateKey("post", keys, instances), "page");
});

test("a named module list does not fall back to another list", () => {
  const lists = { ...mockPage(), refs: { module: { post: [{ moduleKey: "post", id: "1" }] } } } as PagePayload;
  assert.equal(listItems(lists, "article").length, 0);
  assert.equal(listItems(lists, "post")[0]?.id, "1");
});

test("editor tickets stay bound to the issued origin", async () => {
  assert.equal(themeRoute.key, "cms-theme");
  assert.equal(themeRoute.routes.find((route) => route.mate.action === "editor-ticket-verify")?.mate.path, "/public/cms-theme/editor-ticket-verify");
  assert.equal(pageRoute.routes.find((route) => route.mate.action === "preview-refs")?.mate.path, "/public/cms-page/preview-refs");
  const stored: string[] = [];
  const cache = memoryCache();
  const recording: Cache = {
    get: cache.get.bind(cache),
    getMany: (keys) => cache.getMany(keys),
    put: async (key, value, options) => {
      stored.push(value);
      await cache.put(key, value, options);
    },
    delete: cache.delete.bind(cache),
    list: cache.list.bind(cache),
  };
  const issued = await issueEditorTicket(recording, themeKey, { webOrigin: "http://localhost:3000", expiresInSeconds: 60 });
  const accepted = await verifyEditorTicket(recording, themeKey, { ticket: issued.ticket, permission: "preview", webOrigin: "http://localhost:3000" });
  const rejected = await verifyEditorTicket(recording, themeKey, { ticket: issued.ticket, permission: "setting", webOrigin: "http://evil.example" });
  const wrongKey = await verifyEditorTicket(recording, `${themeKey}x`, { ticket: issued.ticket, permission: "preview", webOrigin: "http://localhost:3000" });
  assert.equal(accepted.valid, true);
  assert.equal(rejected.valid, false);
  assert.equal(wrongKey.valid, false);
  assert.match(stored[0] ?? "", /^v1\./);
  assert.equal((stored[0] ?? "").includes("localhost"), false);
  await assert.rejects(
    () => issueEditorTicket(cache, "short", { webOrigin: "http://localhost:3000", expiresInSeconds: 60 }),
    /THEME_KEY is not configured/,
  );
});

test("theme manifest carries the viewport and leaves SEO out", () => {
  assert.match(themeManifest.package.key, moduleKeyPattern);
  assert.deepEqual(themeManifest.viewport, {
    strategy: "responsive",
    previews: [
      { key: "mobile", label: "Mobile", width: 375, height: 812 },
      { key: "desktop", label: "Desktop", width: 1440, height: 900 },
    ],
  });
  assert.deepEqual(themeManifest.modules?.map((module) => module.key), ["page"]);
  assert.equal(themeManifest.modules?.[0]?.templateKey, "page.default");
  assert.equal(themeManifest.modules?.[0]?.routePrefix, "");
  assert.equal("seo" in themeManifest, false);
});

test("theme module keys follow the CMS module key rules", () => {
  const packageInfo = { key: "blog", name: "Blog", version: "1.0.0" } as const;
  const site = { properties: [] as const };
  assert.throws(
    () => defineSiteManifest({
      package: packageInfo,
      site,
      modules: [{ key: "2fa", name: "Two factor", routePrefix: "/two", templateKey: "page" }],
    }),
    /Invalid or duplicate module key: 2fa/,
  );
  assert.throws(
    () => defineSiteManifest({
      package: packageInfo,
      site,
      modules: [{ key: "a".repeat(65), name: "Long", routePrefix: "/long", templateKey: "page" }],
    }),
    /group key length/,
  );
  const child = "b".repeat(65);
  const notesTemplate = [{ key: "notes", instanceKey: "notes", label: "Notes" }] as const;
  const defined = defineSiteManifest({
    package: packageInfo,
    site,
    templates: notesTemplate,
    modules: [
      { key: "notes", name: "Notes", routePrefix: "/notes", templateKey: "notes" },
      { key: child, name: "Child", routePrefix: "/child", templateKey: "notes", parentKey: "notes" },
    ],
  });
  assert.equal(defined.modules?.find((module) => module.key === child)?.parentKey, "notes");
  assert.throws(
    () => defineSiteManifest({
      package: packageInfo,
      site,
      templates: notesTemplate,
      modules: [{ key: "notes", name: "   ", routePrefix: "/notes", templateKey: "notes" }],
    }),
    /Invalid module name: notes/,
  );
  assert.throws(
    () => defineSiteManifest({
      package: packageInfo,
      site,
      templates: notesTemplate,
      modules: [{ key: "notes", name: "Notes", routePrefix: "/en-us", templateKey: "notes" }],
    }),
    /Invalid route prefix: notes/,
  );
  assert.throws(
    () => defineSiteManifest({
      package: packageInfo,
      site,
      templates: notesTemplate,
      modules: [{ key: "page", name: "Page", routePrefix: "/pages", templateKey: "notes" }],
    }),
    /page module route prefix stays empty/,
  );
  const named = defineSiteManifest({
    package: packageInfo,
    site,
    templates: notesTemplate,
    modules: [{ key: "notes", name: " Notes ", routePrefix: "", templateKey: "notes" }],
  });
  assert.equal(named.modules?.[0]?.name, "Notes");
  assert.equal(named.modules?.[0]?.routePrefix, "");
  assert.equal(named.modules?.[0]?.visibility, "public");
  const noted = defineSiteManifest({
    package: packageInfo,
    site: { properties: [{ key: "note", label: "Note", type: "text", visibility: "private" }] },
  });
  assert.equal(noted.site.properties?.[0]?.visibility, "private");
  assert.throws(
    () => defineSiteManifest({
      package: packageInfo,
      site: { properties: [{ key: "note", label: "Note", type: "text", visibility: "hidden" as "private" }] },
    }),
    /Invalid property visibility: site.note/,
  );
  const hidden = defineSiteManifest({
    package: packageInfo,
    site,
    modules: [{ key: "notes", name: "Notes", kind: "model", visibility: "private" }],
  });
  assert.equal(hidden.modules?.[0]?.visibility, "private");
  assert.throws(
    () => defineSiteManifest({
      package: packageInfo,
      site,
      modules: [{ key: "notes", name: "Notes", routePrefix: "", visibility: "private" }],
    }),
    /Page module visibility must be public: notes/,
  );
});

test("the public Service page maps to the Theme payload", async () => {
  const page = adaptPublicPayload({
    kind: "page",
    status: 200,
    templateKey: "page.default",
    themeId: "theme",
    moduleKey: "page",
    entryId: "entry",
    pageId: "page",
    path: "/",
    layout: {
      settings: { brandName: "\u9ed8\u8ba4" },
      settingBinds: { brandName: "{{ site.fields.title | default: setting.value }}" },
      slots: {},
    },
    template: { settings: { backLabel: "\u65b0\u95fb" } },
    page: { slots: { "page.main": [{ key: "home-hero", settings: { h1: "\u6807\u9898" } }] } },
    fields: { site: { title: "\u7ad9\u70b9" }, entry: { title: "\u9996\u9875" } },
    refs: {},
    consent: null,
    analytics: { enabled: false, consent: "required" },
    injections: [],
    seo: { title: "{{ entry.fields.title | truncate: 1 }}" },
    parent: null,
    siteId: "site-1",
    locale: "zh-cn",
    localePrefixed: true,
    defaultLocale: "EN",
    supportedLocales: ["EN", "zh-CN"],
    domainLocale: "zh-CN",
    cache: "public",
    translationComplete: true,
  } as never, new URL("https://example.com/zh-cn?utm=1"));
  if (page.kind !== "page") throw new Error("expected page");
  assert.equal(page.domain.host, "example.com");
  assert.equal(page.domain.defaultLocale, "zh-cn");
  assert.equal(page.domain.canonicalPolicy, undefined);
  assert.equal(page.site.defaultLocale, "en");
  assert.deepEqual(page.site.supportedLocales, ["en", "zh-cn"]);
  assert.equal(page.route.baseUrl, "https://example.com");
  assert.equal(page.route.path, "/");
  assert.equal(page.route.url, "https://example.com/zh-cn");
  assert.equal(page.route.canonical, "https://example.com/zh-cn");
  assert.deepEqual(page.route.query, { utm: "1" });
  assert.equal("translationComplete" in page, false);
  assert.equal(page.module.id, "");
  assert.equal(page.module.key, "page");
  assert.equal(page.module.name, "");
  assert.equal(page.module.routePrefix, "");
  assert.deepEqual(page.modules, []);
  const identified = adaptPublicPayload({
    kind: "page",
    status: 200,
    moduleId: "mod",
    moduleKey: "notes",
    moduleName: "Notes",
    moduleRoutePrefix: "/notes",
    modules: [
      { id: "mod", key: "notes", name: "Notes", routePrefix: "/notes", parentKey: "" },
      { id: "", key: "skip", name: "Skip", routePrefix: "", parentKey: "" },
    ],
    entryId: "entry",
    path: "/notes",
    fields: { parentModule: { title: "Folder" } },
    parent: { entryId: "parent-entry", moduleId: "parent", moduleKey: "folder", moduleName: "Folder", moduleRoutePrefix: "/folder" },
    cache: "public",
  } as never);
  if (identified.kind !== "page") throw new Error("expected page");
  assert.equal(identified.module.id, "mod");
  assert.equal(identified.module.key, "notes");
  assert.equal(identified.module.name, "Notes");
  assert.equal(identified.module.routePrefix, "/notes");
  assert.deepEqual(identified.modules, [{ id: "mod", key: "notes", name: "Notes", routePrefix: "/notes", parentKey: null }]);
  assert.equal(identified.parentModule?.id, "parent");
  assert.equal(identified.parentModule?.key, "folder");
  assert.equal(identified.parentModule?.name, "Folder");
  assert.equal(identified.parentModule?.routePrefix, "/folder");
  assert.equal(identified.parentEntry?.id, "parent-entry");
  assert.equal(page.locale.prefixed, true);
  assert.equal(page.template.setting.backLabel, "\u65b0\u95fb");
  assert.equal((page.page.slots?.["page.main"]?.[0] as { setting?: { h1?: string } }).setting?.h1, "\u6807\u9898");
  assert.deepEqual([...page.cache.tags], ["cms:site:site-1", "cms:site:site-1:locale:zh-cn", "cms:site:site-1:page:page"]);
  assert.equal(applySettingBinds(page, page.theme.setting, page.theme.settingBinds).brandName, "\u7ad9\u70b9");
  assert.equal(useLayout(page).setting.brandName, "\u7ad9\u70b9");
  assert.equal(useLayout(page).messages, page.theme.messages);
  const hero = useSection({
    payload: page,
    section: { key: "home-hero", setting: { h1: "\u9ed8\u8ba4" }, settingBinds: { h1: "{{ site.fields.title | default: setting.value }}" }, messages: { kicker: "\u6587\u6848" } },
  });
  assert.equal(hero.setting.h1, "\u7ad9\u70b9");
  assert.equal(hero.text("h1"), "\u7ad9\u70b9");
  assert.equal(hero.text("kicker"), "\u6587\u6848");
  assert.equal(hero.messages?.kicker, "\u6587\u6848");
  assert.equal(seoHead(page).title, "\u9996");
  assert.equal(pageSeoHead(page)?.title, "\u9996");
  assert.equal(pageSeoHead({ ...page, seo: null })?.title, seoHead({ ...page, seo: null }).title);
  assert.equal(pageSeoHead({ kind: "error", status: 404, reason: "no-page", cache: { mode: "skip", tags: [] } }), undefined);
  const fresh = await renderPayload(new Request("https://example.com/zh-cn?utm=1"), {}, {
    kind: "page",
    status: 200,
    path: "/",
    siteId: "site-1",
    locale: "zh-cn",
    localePrefixed: true,
    cache: "public",
    translationComplete: false,
    fields: {},
    refs: {},
    injections: [],
    seo: null,
  } as never);
  assert.ok(!(fresh instanceof Response));
  assert.equal(fresh.headers.get("cache-control"), "public, max-age=0");
  assert.equal(fresh.headers.get("cloudflare-cdn-cache-control"), "public, max-age=10, stale-while-revalidate=0");
  assert.equal("translationComplete" in fresh.payload, false);
  assert.equal(fresh.payload.kind === "page" && fresh.payload.route.canonical, "https://example.com/zh-cn");
});

test("seo templates and setting binds resolve against the page payload", () => {
  const payload = {
    ...mockPage(),
    route: { baseUrl: "https://example.com", path: "/article/cost", url: "https://example.com/article/cost", canonical: "https://example.com/article/cost" },
    site: { id: "site", fields: { title: " \u7ad9\u70b9 ", seo_title: "\u9ed8\u8ba4\u6807\u9898", seo_favicon: { reference: "asset.image", id: "icon" } } },
    entry: { id: "entry", fields: { title: "\u5f00\u53d1\u6210\u672c\u4e3a\u4ec0\u4e48\u516c\u5f00" } },
    module: { ...mockPage().module, key: "article" },
    locale: { code: "zh-cn", og: "zh_CN", prefixed: false },
    refs: { asset: { image: [{ id: "icon", alt: "\u6807", contentType: "image/png", url: "/icon.png", delivery: { type: "file", url: "/icon.png" } }] } },
    seo: {
      title: "{{ entry.fields.title | truncate: 4 | default: site.fields.seo_title }}",
      icons: [{ rel: "icon", href: "{{ site.fields.seo_favicon | image_url }}" }],
      alternates: [
        { hreflang: "zh-cn", href: "https://example.com/article/cost" },
        { hreflang: "x-default", href: "https://example.com/article/cost" },
        { hreflang: "bad href", href: "https://example.com/article/cost" },
        { hreflang: "en", href: "javascript:alert(1)" },
      ],
    },
  } as PagePayload;
  const head = seoHead(payload);
  assert.equal(head.title, "\u5f00\u53d1\u6210\u672c");
  assert.equal(head.icons[0]?.href, "https://example.com/icon.png");
  const missingIcon = seoHead({ ...payload, seo: {}, site: { id: "site", fields: { title: "\u7ad9\u70b9" } } } as PagePayload);
  assert.deepEqual(missingIcon.icons, [{ rel: "icon", href: "/_/public/cms-site/icon" }]);
  assert.deepEqual(head.alternates, [
    { hreflang: "zh-cn", href: "https://example.com/article/cost" },
    { hreflang: "x-default", href: "https://example.com/article/cost" },
  ]);
  const bound = applySettingBinds(payload, { brandName: "\u9ed8\u8ba4" }, { brandName: "{{ site.fields.missing | trim | default: setting.value }}" });
  assert.equal(bound.brandName, "\u9ed8\u8ba4");
  const titled = applySettingBinds(payload, { brandName: "\u9ed8\u8ba4" }, { brandName: "{{ site.fields.title | trim | default: setting.value }}" });
  assert.equal(titled.brandName, "\u7ad9\u70b9");
  const stored = {
    "colors.background": "#ffffff",
    price: { href: "/price", label: "See pricing" },
    roles: [{ id: "1", name: "Intake", detail: "Clarify the scope first." }],
  };
  const nested = applySettingBinds(payload, stored, {
    "colors.background": "{{ site.fields.title | trim | default: setting.value }}",
    "price.href": "{{ entry.fields.title | default: setting.value }}",
    "price.label": "{{ site.fields.missing | default: setting.value }}",
    "roles.1.name": "{{ site.fields.title | trim | default: setting.value }}",
    "roles.9.name": "{{ site.fields.title | default: setting.value }}",
  });
  assert.equal(nested["colors.background"], "\u7ad9\u70b9");
  assert.equal(nested.colors, undefined);
  assert.deepEqual(nested.price, { href: "\u5f00\u53d1\u6210\u672c\u4e3a\u4ec0\u4e48\u516c\u5f00", label: "See pricing" });
  assert.deepEqual(nested.roles, [{ id: "1", name: "\u7ad9\u70b9", detail: "Clarify the scope first." }]);
  assert.equal(Object.hasOwn(nested, "roles.9.name"), false);
  assert.equal(stored.price.href, "/price");
  assert.equal(stored.roles[0]?.name, "Intake");
  const steps = { steps: [{ text: "Say what you need." }, { id: "2", text: "Estimate the days." }] };
  const stepped = applySettingBinds(payload, steps, {
    "steps.1.text": "{{ site.fields.title | trim | default: setting.value }}",
    "steps.3.text": "{{ site.fields.title | trim | default: setting.value }}",
    "steps.2.text": "{{ entry.fields.title | default: setting.value }}",
  });
  assert.deepEqual(stepped.steps, [
    { text: "\u7ad9\u70b9" },
    { id: "2", text: "\u5f00\u53d1\u6210\u672c\u4e3a\u4ec0\u4e48\u516c\u5f00" },
  ]);
  assert.equal(Object.hasOwn(stepped, "steps.1.text"), false);
  const treeSetting = {
    menu: [{ id: "1", title: "Root", children: [{ id: "1", title: "First", children: [] }, { id: "2", title: "Second", children: [] }] }],
  };
  const treeBound = applySettingBinds(payload, treeSetting, {
    "menu.1.children.2.title": "{{ site.fields.title | trim | default: setting.value }}",
  });
  const treeMissed = applySettingBinds(payload, treeSetting, {
    "menu.1.2.title": "{{ site.fields.title | trim | default: setting.value }}",
  });
  const boundNodes = treeBound.menu as Array<{ children: Array<{ title: string }> }>;
  const missedNodes = treeMissed.menu as Array<{ children: Array<{ title: string }> }>;
  assert.equal(boundNodes[0]?.children[1]?.title, "\u7ad9\u70b9");
  assert.equal(missedNodes[0]?.children[1]?.title, "Second");
  assert.equal(treeSetting.menu[0]?.children[1]?.title, "Second");
  assert.equal(steps.steps[0]?.text, "Say what you need.");
  assert.equal(useTemplate({ ...payload, page: { id: "page", routePath: "/article/cost", templateKey: "article.default", instanceKey: "article.default" }, template: { id: "template", key: "article.default", instanceKey: "article.default", setting: { backLabel: "\u9ed8\u8ba4" }, settingBinds: { backLabel: "{{ site.fields.title | trim | default: setting.value }}" }, messages: {}, slots: {} } }).setting.backLabel, "\u7ad9\u70b9");
  assert.equal(useTemplate({ kind: "error", status: 404, reason: "no-page", cache: { mode: "skip", tags: [] }, page: { id: "", routePath: "/missing", templateKey: "error", instanceKey: "error" } }).key, "error");
  assert.deepEqual(renderSeoTemplateValue({ name: "{{ site.fields.title | trim }}", lang: "{{ locale.code }}" }, payload, payload.route.baseUrl), {
    name: "\u7ad9\u70b9",
    lang: "zh-cn",
  });
  assert.equal(renderSeoTemplateValue("{{ page.fields.title | append_site_title: site.fields.title }}", { page: { fields: { title: "\u6587\u7ae0\u6807\u9898" } }, site: { fields: { title: "\u7ad9\u70b9" } } }, "https://blog.example"), "\u6587\u7ae0\u6807\u9898 | \u7ad9\u70b9");
  assert.equal(renderSeoTemplateValue("{{ page.fields.title | append_site_title: site.fields.title }}", { page: { fields: { title: "\u641c\u7d22\u6807\u9898 | \u7ad9\u70b9" } }, site: { fields: { title: "\u7ad9\u70b9" } } }, "https://blog.example"), "\u641c\u7d22\u6807\u9898 | \u7ad9\u70b9");
  assert.equal(renderSeoTemplateValue("{{ page.fields.title | append_site_title: site.fields.title }}", { page: { fields: { title: "" } }, site: { fields: { title: "\u7ad9\u70b9" } } }, "https://blog.example"), "\u7ad9\u70b9");
});

function memoryCache(): Cache {
  const values = new Map<string, string>();
  return {
    async get(key) {
      return values.get(key) ?? null;
    },
    async put(key, value) {
      values.set(key, value);
    },
    async delete(key) {
      values.delete(key);
    },
    async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
    async list() {
      return [...values.keys()];
    },
  };
}

test("open links keep the preview ticket on the current origin", () => {
  const ticket = "11111111-1111-4111-8111-111111111111";
  const payload = { previewTicket: ticket, locale: { code: "en", og: "en", prefixed: false } } as PagePayload;
  assert.equal(openHref(payload, "/about", "https://example.com/page"), "/about?ticket=" + ticket);
  assert.equal(openHref(payload, "/search?keyword=a", "https://example.com/search"), "/search?keyword=a&ticket=" + ticket);
  assert.equal(openHref(payload, "mailto:a@example.com", "https://example.com/page"), "mailto:a@example.com");
  assert.equal(openHref(payload, "/about"), "/about");
  assert.deepEqual(previewTicketField(ticket), { name: "ticket", value: ticket });
  assert.equal(previewTicketField("editor-ticket"), undefined);
});

test("ItemList uses ordered visible entries on the document host only when the SEO recipe requests it", async () => {
  const { paginatedDocument } = await import("@platform/theme/pagination.ts");
  const url = new URL("https://ja.example.org/catalog");
  const base = { ...mockPage(), preview: undefined, seoNoindex: false,
    route: { baseUrl: url.origin, path: url.pathname, url: url.href, canonical: url.href },
    seo: { jsonLd: [{ "@type": "CollectionPage" }, "{{ list.itemList }}"] },
  } as PagePayload;
  const items = [
    { id: "b", title: "Second catalog", href: "/catalog/b" },
    { id: "a", title: "First catalog", href: "/catalog/a" },
  ];
  const readAlternate = async () => assert.fail("Unexpected alternate list query on page one");
  const lists = [{ pageSize: 10, items }];
  const document = await paginatedDocument(base, url, {}, lists, readAlternate);
  const entities = seoHead({ ...base, seoDocument: document }).jsonLd.map(value => JSON.parse(value));
  assert.deepEqual(entities.find(entity => entity["@type"] === "ItemList")?.itemListElement, [
    { "@type": "ListItem", position: 1, name: "Second catalog", url: "https://ja.example.org/catalog/b" },
    { "@type": "ListItem", position: 2, name: "First catalog", url: "https://ja.example.org/catalog/a" },
  ]);
  const graph = { ...base, seo: { jsonLd: [{ "@context": "https://schema.org", "@graph": ["{{ list.itemList }}"] }] } };
  const graphDocument = await paginatedDocument(graph, url, {}, lists, readAlternate);
  const [outputGraph] = seoHead({ ...graph, seoDocument: graphDocument }).jsonLd.map(value => JSON.parse(value));
  assert.deepEqual(outputGraph["@graph"], [entities.find(entity => entity["@type"] === "ItemList")]);
  const [emptyGraph] = seoHead(graph).jsonLd.map(value => JSON.parse(value));
  assert.equal(emptyGraph["@type"], "WebPage");
  const empty = await paginatedDocument(base, url, {}, [], readAlternate);
  assert.deepEqual(seoHead({ ...base, seoDocument: empty }).jsonLd.map(value => JSON.parse(value)["@type"]), ["CollectionPage"]);
  const disabled = { ...base, seo: { jsonLd: [{ "@type": "CollectionPage" }] } };
  const withoutItemList = await paginatedDocument(disabled, url, {}, lists, readAlternate);
  assert.ok(document?.pagination);
  assert.ok(withoutItemList?.pagination);
  assert.deepEqual(withoutItemList.pagination.itemList, document.pagination.itemList);
  assert.deepEqual(seoHead({ ...disabled, seoDocument: withoutItemList }).jsonLd.map(value => JSON.parse(value)["@type"]), ["CollectionPage"]);
  assert.equal(withoutItemList.pagination.firstItemTitle, "Second catalog");
});

test("pagination respects an explicit canonical even when another SEO expression is unresolved", async () => {
  const { paginatedDocument } = await import("@platform/theme/pagination.ts");
  const url = new URL("https://example.org/catalog");
  const payload = mockPage({
    path: url.pathname, route: { baseUrl: url.origin },
    entry: { fields: { title: "Widget", canonicalPath: "/main-catalog" } },
    seo: {
      title: "{{ pagination.heading | required }}",
      canonical: "{{ entry.fields.canonicalPath }}",
      jsonLd: ["{{ list.itemList }}"],
    },
  });
  const lists = [{ pageSize: 1, items: [{ id: "widget", title: "Widget", href: "/catalog/widget" }] }];
  assert.equal(await paginatedDocument(payload, url, {}, lists, async () => []), undefined);
  assert.equal(seoHead(payload).canonical, "https://example.org/main-catalog");
});

test("breadcrumb recipes share the parent chain in graphs and preserve explicit item lists", () => {
  const payload = {
    ...mockPage({
      path: "/catalog/widget",
      route: { baseUrl: "https://example.org" },
      entry: { fields: { title: "Widget", entityType: "BreadcrumbList" } },
      seo: { jsonLd: [{ "@graph": [
        { "@type": "CollectionPage", breadcrumb: { "@type": "BreadcrumbList" } },
        { "@type": "WebPage", breadcrumb: { "@id": "#automatic" } },
        { "@type": "https://schema.org/BreadcrumbList", "@id": "#automatic" },
        { "@type": "{{ entry.fields.entityType }}", "@id": "#manual", itemListElement: [] },
      ] }] },
    }),
    ancestors: [{ id: "catalog", title: "Catalog", path: "/catalog" }],
  };
  const [document] = seoHead(payload).jsonLd.map(block => JSON.parse(block));
  const [collection, page, automatic, manual] = document["@graph"];
  const expected = [
    { "@type": "ListItem", position: 1, name: "Catalog", item: "https://example.org/catalog" },
    { "@type": "ListItem", position: 2, name: "Widget", item: "https://example.org/catalog/widget" },
  ];
  assert.deepEqual(automatic.itemListElement, expected);
  assert.deepEqual(collection.breadcrumb.itemListElement, expected);
  assert.deepEqual(page.breadcrumb, { "@id": "#automatic" });
  assert.deepEqual(manual.itemListElement, []);

  const [topLevel] = seoHead({ ...payload, ancestors: [] }).jsonLd.map(block => JSON.parse(block));
  assert.deepEqual(topLevel["@graph"], [
    { "@type": "CollectionPage" },
    { "@type": "WebPage" },
    { "@type": "BreadcrumbList", "@id": "#manual", itemListElement: [] },
  ]);
});

test("breadcrumb graph references resolve against the requested page and inline context base", () => {
  const request = new URL("https://example.org/catalog?page=2");
  const payload = adaptPublicPayload({
    kind: "page",
    path: "/catalog",
    fields: { entry: { title: "Catalog" } },
    seo: { canonical: "/collection", jsonLd: [{ "@graph": [
      { "@type": "WebPage", breadcrumb: { "@id": "https://example.org/catalog?page=2#crumbs" } },
      { "@type": "WebPage", breadcrumb: { "@id": "https://example.org/catalog#crumbs" } },
      { "@type": "WebPage", breadcrumb: { "@context": { "@base": "/catalog?page=2" }, "@id": "#crumbs" } },
      { "@type": "BreadcrumbList", "@id": "#crumbs" },
    ] }, {
      "@context": ["https://schema.org", { "@base": "/other" }],
      "@graph": [
        { "@type": "WebPage", breadcrumb: { "@id": "https://example.org/other#crumbs" } },
        { "@type": "BreadcrumbList", "@id": "#crumbs" },
      ],
    }, {
      "@context": { "@base": null },
      "@graph": [
        { "@type": "WebPage", breadcrumb: { "@id": "https://example.org/catalog?page=2#unresolved" } },
        { "@type": "BreadcrumbList", "@id": "#unresolved" },
      ],
    }] },
  }, request);
  assert.equal(payload.kind, "page");
  if (payload.kind !== "page") return;
  const [page, other, withoutBase] = seoHead(payload).jsonLd.map(item => JSON.parse(item));
  assert.deepEqual(page["@graph"], [
    { "@type": "WebPage" },
    { "@type": "WebPage", breadcrumb: { "@id": "https://example.org/catalog#crumbs" } },
    { "@type": "WebPage" },
  ]);
  assert.deepEqual(other["@graph"], [{ "@type": "WebPage" }]);
  assert.deepEqual(withoutBase, {
    "@context": { "@base": null },
    "@graph": [{ "@type": "WebPage", breadcrumb: { "@id": "https://example.org/catalog?page=2#unresolved" } }],
  });
});

test("a translation publication replaces only the affected locale's documents", async () => {
  const memory = new Map<string, string>();
  const locals = { env: { SERVICE_CACHE: {
    get: async (key: string) => memory.get(key) ?? null,
    put: async (key: string, value: string) => { memory.set(key, value); },
    delete: async (key: string) => { memory.delete(key); },
  } } };
  const host = "blog.example";
  const source = { locale: "en", generation: null };
  const french = { locale: "fr", generation: null };
  await storeDocumentCache(locals, host, "/", new Response("English"), "", "", source);
  await storeDocumentCache(locals, host, "/fr", new Response("French"), "", "", french);
  const snapshot = memory.get(documentCacheKey(host, "/fr"))!;
  const prefetched = { snapshot, locale: "fr", generation: null };
  assert.equal(await (await readDocumentCache(locals, host, "/fr", "", "", undefined, prefetched))?.text(), "French");
  assert.equal(await readDocumentCache(locals, host, "/fr", "", "", undefined, { ...prefetched, generation: "translated" }), undefined);
  memory.set(translationLocaleGenerationKey("fr"), "translated");
  assert.equal(await readDocumentCache(locals, host, "/fr"), undefined);
  assert.equal(await (await readDocumentCache(locals, host, "/"))?.text(), "English");
  memory.set(translationLocaleGenerationKey("de"), "concurrent-publication");
  await storeDocumentCache(locals, host, "/fr", new Response("Late rendering"), "", "", french);
  assert.equal(await readDocumentCache(locals, host, "/fr"), undefined);
  await storeDocumentCache(locals, host, "/fr", new Response("Updated French"), "", "", { ...french, generation: "translated" });
  assert.equal(await (await readDocumentCache(locals, host, "/fr"))?.text(), "Updated French");
});
