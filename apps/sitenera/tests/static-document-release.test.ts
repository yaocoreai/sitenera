import assert from "node:assert/strict";
import test from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import type { R2Bucket } from "@platform/storage/r2-contracts.ts";
import { ifNoneMatchMatches } from "@platform/http/cache-control.ts";
import { analyticsConsentCookie } from "@platform/theme/analytics-consent.ts";
import { readPublicDocumentCapture } from "@platform/theme/document-capture.ts";
import { createWorkersFetchHandler } from "@sitenera/service/workers-entry.ts";
import { batchWorkersCachePurge } from "@sitenera/service/workers-cache-purge.ts";
import { runWithWorkersEnvironment } from "@platform/service/host.ts";
import { workersPublication } from "@sitenera/service/workers-publication-port.ts";
import type { PublishedDocumentProps } from "@sitenera/service/workers-static-cache.ts";
import "@sitenera/service/workers-publication.ts";
import { publishStaticOriginInventory } from "@sitenera/service/static-origin-inventory.ts";
import {
  buildStaticDocumentRelease, publishStaticCollection, readBrowserConsentDocumentRender, readStaticDocumentRender, retireObsoleteStaticDocument, serveDocumentRelease, serveStaticDocument, staticDocumentAddress, staticDocumentOrigins, staticDocumentReleaseStatus, staticDocumentTarget, staticDocumentUrls, switchStaticDocumentRelease,
} from "@sitenera/service/static-document-release.ts";

test("automatic static origins admit canonical document requests without changing exact address selection", () => {
  const configured = "https://site.example/*,https://exact.example/page,https://site.example/invalid/*";
  assert.deepEqual(staticDocumentOrigins(configured), ["https://site.example"]);
  assert.deepEqual(staticDocumentUrls(configured), ["https://exact.example/page"]);
  assert.equal(staticDocumentTarget(new Request("https://site.example/ja-jp/catalog"), configured)?.pathname, "/ja-jp/catalog");
  assert.equal(staticDocumentTarget(new Request("https://exact.example/page"), configured)?.pathname, "/page");
  for (const url of ["https://site.example/page?ticket=1", "https://site.example/storage/file", "https://site.example/_/admin", "https://other.example/catalog"]) {
    assert.equal(staticDocumentTarget(new Request(url), configured), undefined);
  }
  assert.equal(staticDocumentTarget(new Request("https://site.example/image.png", { headers: { accept: "image/webp,image/*" } }), configured), undefined);
});

test("published pagination serves only canonical variants of the active collection release", async () => {
  const { bucket } = bucketFixture();
  const base = new URL("https://site.example/fr/catalog");
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: "https://site.example/*" };
  const read = (suffix: string) => serveStaticDocument(
    Object.assign(new Request(base.href + suffix), { cf: { country: "US" } }), environment);
  let count = 3;
  const renderPage = async (address: URL) => {
    if (address.search === "?page=3") {
      return new Response(null, { status: 301, headers: { location: base.pathname + "/page/3" } });
    }
    const capture = readPublicDocumentCapture(new Request(address))!;
    capture.ready = true;
    capture.sharedAcrossVisitors = true;
    if (address.href === base.href) capture.paginationPages = count;
    else if (address.search === "?page=2") capture.paginationPage = 2;
    else if (address.pathname.endsWith("/page/3")) capture.paginationPage = 3;
    return new Response(`<html>${address.pathname}${address.search}</html>`, { headers: { "content-type": "text/html" } });
  };
  const publish = (version: string, page?: number) => publishStaticCollection(bucket, base, version, async () => true,
    new AbortController().signal, renderPage, { browserConsent: false, page });
  assert.equal(await publish("first"), 3);
  assert.equal(await read("?page=2"), undefined);
  await publish("first", 2);
  await publish("first", 3);
  assert.equal(await (await read("?page=2"))?.text(), "<html>/fr/catalog?page=2</html>");
  assert.equal(await (await read("/page/3"))?.text(), "<html>/fr/catalog/page/3</html>");
  for (const suffix of ["?page=03", "?page=2&tag=red", "?page=3", "/page/2", "?page=9999"]) {
    assert.equal(await read(suffix), undefined);
  }
  const first = await staticDocumentReleaseStatus(bucket, base);
  count = 1;
  assert.equal(await publish("second"), 1);
  assert.equal(await read("?page=2"), undefined);
  assert.equal(await read("/page/3"), undefined);
  await switchStaticDocumentRelease(bucket, base, first!.artifact);
  assert.equal(await (await read("?page=2"))?.text(), "<html>/fr/catalog?page=2</html>");
  const literal = new URL(base.href + "/page/3");
  await buildStaticDocumentRelease(bucket, literal, "literal", async () => true,
    async () => new Response("<html>Literal route</html>", { headers: { "content-type": "text/html", "x-sitenera-edge-cache": "HIT" } }));
  assert.equal(await (await read("/page/3"))?.text(), "<html>Literal route</html>");
  await retireObsoleteStaticDocument(bucket, literal, async () => true);
  assert.equal(await read("/page/3"), undefined);
});

function bucketFixture() {
  const values = new Map<string, { bytes: ArrayBuffer; etag: string; customMetadata?: Record<string, string> }>();
  const reads: string[] = [];
  const headReads: string[] = [];
  const rangedReads: { key: string; length: number | undefined }[] = [];
  const conditionalReads: { key: string; etag: string; returnedBody: boolean }[] = [];
  const bucket: R2Bucket = {
    async head(key) {
      headReads.push(key);
      const record = values.get(key);
      return record ? { key, size: record.bytes.byteLength, etag: record.etag, customMetadata: record.customMetadata } : null;
    },
    async get(key, options) {
      reads.push(key);
      const record = values.get(key);
      const etag = options?.onlyIf?.etagDoesNotMatch;
      const unchanged = etag !== undefined && etag === record?.etag;
      if (etag !== undefined) conditionalReads.push({ key, etag, returnedBody: !!record && !unchanged });
      if (!record) return null;
      const range = options?.range;
      if (range) rangedReads.push({ key, length: range.length });
      const bytes = new Uint8Array(record.bytes, range?.offset ?? 0).subarray(0, range?.length);
      const body = unchanged ? null : new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 7));
          controller.enqueue(bytes.subarray(7));
          controller.close();
        },
      });
      return { ...record, key, size: record.bytes.byteLength, body };
    },
    async put(key, data, options) {
      const previous = values.get(key);
      const condition = options?.onlyIf as Headers | undefined;
      if ((condition?.get("if-none-match") === "*" && previous) ||
          (condition?.has("if-match") && condition.get("if-match") !== '"' + previous?.etag + '"')) return null;
      const etag = crypto.randomUUID();
      values.set(key, { etag, bytes: await new Response(data).arrayBuffer(), customMetadata: options?.customMetadata as Record<string, string> | undefined });
      return { etag };
    },
    async delete(key) { values.delete(key); },
    async list() { return { objects: [], truncated: false }; },
  };
  return { bucket, reads, headReads, values, conditionalReads, rangedReads };
}

const address = "https://site.example/ja-jp";
const url = staticDocumentAddress(address)!;
const current = async () => true;
const render = (edition: string) => async (country: string) => new Response(
  `<html lang="ja-JP" data-analytics-enabled="1" data-analytics-consent="${country === "DE" ? "required" : "exempt"}" data-consent-version="2">${edition}-${country}</html>`,
  { headers: { "content-type": "text/html; charset=utf-8", "x-sitenera-edge-cache": "HIT",
    vary: "cookie, cf-ipcountry, cf-region-code", "set-cookie": "wu_a=builder-id" } },
);
const renderCompressible = (edition: string) => async (country: string) => {
  const response = await render(edition)(country);
  return new Response((await response.text()).replace("</html>", "Sample published content. ".repeat(1024) + "</html>"),
    { headers: response.headers });
};
const visit = (country: string, init?: RequestInit) => Object.assign(new Request(address, init), { cf: { country } });

test("static routing indexes the current list and keeps page URL checks", () => {
  const next = "https://site.example/zh-cn";
  const api = "https://site.example/_/public/cms-page/get";
  const configured = ` ${address}, ${next}, ${address}, ${api}`;
  assert.deepEqual(staticDocumentUrls(configured), [address, next]);
  assert.equal(staticDocumentTarget(new Request(address), configured)?.href, address);
  assert.equal(staticDocumentTarget(new Request(api), configured), undefined);
  assert.equal(staticDocumentTarget(new Request(address + "?ticket=preview"), configured), undefined);
  assert.equal(staticDocumentTarget(new Request(address), next), undefined);
  assert.equal(staticDocumentTarget(new Request(next), next)?.href, next);
  assert.equal(staticDocumentTarget(new Request(address), configured)?.href, address);
});

test("publication captures the cached render after consuming the cold response", async () => {
  const signal = new AbortController().signal;
  const cold = new Response("cold");
  const cached = await render("current")("US");
  const redirect = Response.redirect("https://site.example/new");
  const requests = [cold, cached, redirect];
  const next = async () => requests.shift()!;
  assert.equal(await readStaticDocumentRender(url, next, signal), cached);
  assert.equal(cold.bodyUsed, true);
  assert.equal(cached.bodyUsed, false);
  assert.equal(await readStaticDocumentRender(url, next, signal), redirect);
  assert.equal(requests.length, 0);
});

test("publication reuses the first render after the trusted capture validates the completed stream", async () => {
  let calls = 0;
  const response = await readStaticDocumentRender(url, async () => {
    calls++;
    const capture = readPublicDocumentCapture(new Request(url));
    assert.ok(capture);
    assert.equal(readPublicDocumentCapture(new Request(url.href + "?other")), undefined);
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode("<html>Edition</html>")); },
      pull(controller) {
        capture.ready = true;
        controller.close();
      },
    }), { headers: { "content-type": "text/html", "x-sitenera-edge-cache": "MISS" } });
  }, new AbortController().signal);
  assert.equal(calls, 1);
  assert.equal(response.headers.get("x-sitenera-edge-cache"), "HIT");
  assert.equal(await response.text(), "<html>Edition</html>");
});

test("a pilot can be disabled and resumed before any HTML has been published", async () => {
  const { bucket } = bucketFixture();
  await switchStaticDocumentRelease(bucket, url, null);
  assert.equal(await buildStaticDocumentRelease(bucket, url, "one", current, render("one")), undefined);
  await switchStaticDocumentRelease(bucket, url, "resume");
  assert.ok(await buildStaticDocumentRelease(bucket, url, "one", current, render("one")));
});

test("publication renders a validated visitor-independent document once", async () => {
  const { bucket } = bucketFixture();
  const countries: string[] = [];
  const signal = new AbortController().signal;
  const html = "<html>Shared edition</html>";
  await buildStaticDocumentRelease(bucket, url, "shared", current, async country => {
    countries.push(country);
    return readStaticDocumentRender(url, async () => {
      const capture = readPublicDocumentCapture(new Request(url));
      assert.ok(capture);
      capture.sharedAcrossVisitors = true;
      return new Response(html, { headers: {
        "content-type": "text/html", "x-sitenera-edge-cache": "HIT", vary: "accept-encoding",
      } });
    }, signal);
  });
  assert.deepEqual(countries, ["US"]);
  assert.equal((await staticDocumentReleaseStatus(bucket, url))?.shared, true);
  const response = await serveDocumentRelease(new Request(url), url, bucket, async () => {
    assert.fail("A shared document must not resolve the visitor region");
  });
  assert.equal(await response?.text(), html);
});

test("a varying response keeps its regional publications even when capture marks it shared", async () => {
  const { bucket } = bucketFixture();
  const countries: string[] = [];
  const signal = new AbortController().signal;
  await buildStaticDocumentRelease(bucket, url, "regional", current, async country => {
    countries.push(country);
    return readStaticDocumentRender(url, async () => {
      const capture = readPublicDocumentCapture(new Request(url));
      assert.ok(capture);
      capture.sharedAcrossVisitors = true;
      return render("regional")(country);
    }, signal);
  });
  assert.deepEqual(countries, ["US", "DE", "CH"]);
  assert.equal((await staticDocumentReleaseStatus(bucket, url))?.shared, undefined);
  for (const country of countries) {
    const response = await serveStaticDocument(visit(country), {
      STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address,
    }, undefined, async () => undefined);
    assert.match(await response!.text(), new RegExp("regional-" + country));
  }
});

test("identical regional responses share immutable artifacts across publication and rollback", async () => {
  const { bucket, values } = bucketFixture();
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address };
  const visitDocument = (country: string, headers?: HeadersInit) =>
    serveStaticDocument(visit(country, { headers }), environment, undefined, async () => undefined);
  const html = "<html lang=\"ja\">" + "同じ公開ページです。".repeat(2000) + "</html>";
  const common = (language = "ja") => new Response(html, { headers: {
    "content-type": "text/html", "content-language": language, "x-sitenera-edge-cache": "HIT",
  } });
  const regional = await buildStaticDocumentRelease(bucket, url, "regional", current, async country => common(country === "DE" ? "de" : "ja"));
  assert.equal((await staticDocumentReleaseStatus(bucket, url))?.shared, undefined);
  assert.equal((await visitDocument("DE"))?.headers.get("content-language"), "de");
  const shared = await buildStaticDocumentRelease(bucket, url, "shared", current, async () => common());
  const release = await staticDocumentReleaseStatus(bucket, url);
  assert.equal(release?.shared, true);
  assert.deepEqual(release?.gzip, ["shared"]);
  assert.deepEqual(release?.br, ["shared"]);
  assert.deepEqual([...values.keys()].filter(key => key.includes(`/${shared}/`)).map(key => key.split("/").at(-1)).sort(),
    ["shared.html", "shared.html.br", "shared.html.gz"]);
  const local = await serveDocumentRelease(new Request(address), url, bucket, async () => {
    throw new Error("The shared release must not resolve geography");
  });
  assert.equal(await local?.text(), html);
  const open = await visitDocument("US", { "accept-encoding": "gzip" });
  assert.equal(gunzipSync(Buffer.from(await open!.arrayBuffer())).toString(), html);
  const conditional = await visitDocument("CH", { "accept-encoding": "gzip", "if-none-match": open!.headers.get("etag")! });
  assert.equal(conditional?.status, 304);
  await switchStaticDocumentRelease(bucket, url, "previous");
  assert.equal((await staticDocumentReleaseStatus(bucket, url))?.artifact, regional);
  assert.equal((await visitDocument("DE"))?.headers.get("content-language"), "de");
  await switchStaticDocumentRelease(bucket, url, "previous");
  assert.equal((await staticDocumentReleaseStatus(bucket, url))?.shared, true);
  assert.equal((await visitDocument("DE"))?.headers.get("content-language"), "ja");
});

test("the Worker's static document path reads R2 before Astro and preserves visitor behavior", async () => {
  const { bucket, reads, headReads } = bucketFixture();
  const feed = createWorkersFetchHandler(async () => new Response("SSR"));
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address };
  assert.equal(await (await feed(visit("US"), environment)).text(), "SSR");
  const first = await buildStaticDocumentRelease(bucket, url, "one", current, renderCompressible("one"));
  assert.ok(first);
  reads.length = 0;
  const cold = await feed(visit("US"), environment);
  assert.match(await cold.text(), /one-US/);
  assert.equal(cold.headers.get("set-cookie"), null);
  assert.equal(cold.headers.get("x-sitenera-static-visitor"), null);
  assert.equal(reads.length, 2);
  const german = await feed(visit("DE"), environment);
  assert.match(await german.text(), /one-DE/);
  assert.equal(german.headers.get("set-cookie"), null);
  const moved = await feed(visit("DE", { headers: { cookie: "wu_a=visitor" } }), environment);
  assert.match(moved.headers.get("set-cookie") ?? "", /^wu_a=;.*Max-Age=0/);
  await moved.text();
  reads.length = 0;
  const head = await feed(visit("CH", { method: "HEAD", headers: { "accept-encoding": "gzip" } }), environment);
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(head.headers.get("content-encoding"), "gzip");
  assert.match(head.headers.get("etag") ?? "", /-opt-out-gzip"$/);
  assert.equal(reads.length, 1);
  assert.match(reads[0]!, /\/current$/);
  assert.equal(headReads.length, 1);
  assert.match(headReads[0]!, /\/opt-out\.html\.gz$/);
  for (const request of [
    visit("US", { headers: { cookie: "wu_consent=present" } }),
    visit("US", { headers: { "x-cms-fragment": "main" } }),
    new Request(address + "?ticket=preview"),
  ]) {
    assert.equal(await (await feed(request, environment)).text(), "SSR");
  }
});

test("the automatic Workers inventory skips unknown static pointers and refreshes without blocking delivery", async t => {
  const { bucket, reads, conditionalReads } = bucketFixture();
  const visitorBucket = { ...bucket };
  const environment = { STORAGE: visitorBucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: url.origin + "/*" };
  const missing = new URL("/new-page", url);
  const request = (target: URL, headers?: HeadersInit) => Object.assign(new Request(target, { headers }), { cf: { country: "US" } });
  const pending: Promise<unknown>[] = [];
  const serve = (target: URL, headers?: HeadersInit) => serveStaticDocument(request(target, headers), environment,
    promise => { pending.push(promise); }, async () => undefined);
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  await buildStaticDocumentRelease(bucket, url, "ready", current, render("ready"));
  await publishStaticOriginInventory(bucket, 1, { origins: [url.origin], addresses: [url.href] });

  assert.equal(await serve(missing), undefined);
  await Promise.all(pending.splice(0));
  reads.length = 0;
  assert.equal(await serve(missing), undefined);
  assert.deepEqual(reads, []);
  assert.match(await (await serve(url))!.text(), /ready-US/);
  assert.equal(reads.length, 2);

  clock += 2_001;
  reads.length = 0;
  assert.equal(await serve(missing), undefined);
  await Promise.all(pending.splice(0));
  assert.equal(reads.length, 2);
  assert.equal(conditionalReads.at(-1)?.returnedBody, false);
  assert.match(conditionalReads.at(-1)?.key ?? "", /\/origin-routes\.json$/);
  reads.length = 0;
  assert.equal(await serve(missing), undefined);
  assert.deepEqual(reads, []);

  await buildStaticDocumentRelease(bucket, missing, "new", current, render("new"));
  await publishStaticOriginInventory(bucket, 2, { origins: [url.origin], addresses: [url.href, missing.href] });
  await publishStaticOriginInventory({ ...bucket }, 1, { origins: [url.origin], addresses: [url.href] });
  reads.length = 0;
  assert.equal(await serve(missing), undefined);
  assert.deepEqual(reads, []);
  assert.match(await (await serve(missing, { "cache-control": "no-cache" }))!.text(), /new-US/);
  clock += 2_001;
  assert.match(await (await serve(missing))!.text(), /new-US/);
  await Promise.all(pending.splice(0));
  assert.equal(conditionalReads.at(-1)?.returnedBody, true);
  reads.length = 0;
  assert.match(await (await serve(missing))!.text(), /new-US/);
  assert.equal(reads.length, 2);

  const offlineBucket: R2Bucket = { ...bucket, async get(key, options) {
    if (key.endsWith("/origin-routes.json")) throw new Error("Inventory unavailable");
    return bucket.get(key, options);
  } };
  const fallback = await serveStaticDocument(request(url), { ...environment, STORAGE: offlineBucket },
    promise => { pending.push(promise); }, async () => undefined);
  await Promise.all(pending.splice(0));
  assert.match(await fallback!.text(), /ready-US/);
});

test("a browser-consent release accepts only public cookies within its enabled pilot and survives rollback", async () => {
  const { bucket } = bucketFixture();
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address, CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address };
  const publish = (version: string) => buildStaticDocumentRelease(bucket, url, version, current, async () => {
    assert.fail("The browser-consent artifact should avoid all regional renders");
  }, async () => ({
    bytes: new TextEncoder().encode('<html data-cms-consent-delivery="browser">' + version + '</html>'),
    headers: JSON.stringify({ "content-type": "text/html" }), vary: [],
  }));
  await publish("one");
  const us = await serveStaticDocument(visit("US"), environment);
  const eu = await serveStaticDocument(visit("DE", { headers: { cookie: "cms-consent=all.2; wu_a=previous" } }), environment);
  assert.equal(eu?.headers.get("etag"), us?.headers.get("etag"));
  assert.equal(eu?.headers.get("set-cookie"), null);
  assert.equal(await us?.text(), await eu?.text());
  assert.equal(await serveStaticDocument(visit("DE", { headers: { cookie: "account=private" } }), environment), undefined);
  assert.equal(await serveStaticDocument(visit("DE"), { ...environment, CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: undefined }), undefined);
  await publish("two");
  await switchStaticDocumentRelease(bucket, url, "previous");
  assert.equal((await staticDocumentReleaseStatus(bucket, url))?.browserConsent, true);
  assert.match(await (await serveStaticDocument(visit("US"), environment))?.text() ?? "", /one/);
});

test("an incomplete translation shares one render, expires before SSR, and keeps the previous stable release", async t => {
  const { bucket, reads, values } = bucketFixture();
  const environment = {
    STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address,
    CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address, CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin,
  };
  const ctx = { cache: { purge: async () => ({ success: true }) } };
  const fallback = createWorkersFetchHandler(async request => new Response(request.headers.get("cookie") ?? "SSR"));
  const stable = await buildStaticDocumentRelease(bucket, url, "stable", current, render("stable"));
  let now = 1_790_000_000_000;
  t.mock.method(Date, "now", () => now);
  let captures = 0;
  const publish = (version: string) => buildStaticDocumentRelease(bucket, url, version, current,
    async () => assert.fail("A shared capture must avoid the regional renders"),
    () => readBrowserConsentDocumentRender(url, async () => {
      captures++;
      const capture = readPublicDocumentCapture(new Request(url))!;
      assert.equal(capture.browserConsent, true);
      capture.ready = true;
      capture.ttlSeconds = 10;
      return new Response("<html>Shared translation</html>", { headers: { "content-type": "text/html" } });
    }, new AbortController().signal));
  await publish("provisional-first");
  const artifact = await publish("provisional-second");
  assert.ok(artifact);
  assert.equal(captures, 2);
  const release = await staticDocumentReleaseStatus(bucket, url);
  assert.equal(release?.previous, stable);
  assert.equal(release?.expiresAt, now + 10_000);
  const pointer = [...values].find(([key]) => key.endsWith("/current"))?.[1];
  assert.ok(pointer);
  const stored = JSON.parse(new TextDecoder().decode(pointer.bytes));
  assert.equal(stored.artifact, null);
  assert.equal(stored.provisionalArtifact, artifact);
  const response = await fallback(visit("US"), environment, ctx);
  assert.equal(await response.text(), "<html>Shared translation</html>");
  assert.equal(response.headers.get("cache-tag"), null);
  assert.equal(response.headers.get("cloudflare-cdn-cache-control"), "no-store");
  const headers = { "if-none-match": response.headers.get("etag")!, cookie: "cms-consent=all.2" };
  assert.equal((await fallback(visit("DE", { headers }), environment, ctx)).status, 304);

  now += 10_000;
  reads.length = 0;
  const expired = await fallback(visit("DE", { headers }), environment, ctx);
  assert.equal(expired.status, 200);
  assert.equal(await expired.text(), headers.cookie);
  assert.equal(reads.length, 1);
  assert.match(reads[0], /\/current$/);
  assert.equal(await publish("provisional-second"), undefined);
  assert.equal(captures, 2);
  now--;
  const delayed = await serveDocumentRelease(new Request(url), url, bucket, async () => undefined, {
    async openCache() { now++; return undefined; },
  }, true);
  assert.equal(delayed, undefined);
  await assert.rejects(switchStaticDocumentRelease(bucket, url, artifact), /provisional static document/);
  await switchStaticDocumentRelease(bucket, url, "previous");
  assert.equal((await staticDocumentReleaseStatus(bucket, url))?.artifact, stable);
});

test("a manual Workers Cache rollback retries the purge without switching the release again", async () => {
  const { bucket } = bucketFixture();
  const environment = {
    NODE_ENV: "production", STORAGE: bucket, CLOUDFLARE_DOCUMENT_EDGE_HOSTS: url.hostname, CLOUDFLARE_STATIC_DOCUMENT_URLS: address,
    CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address, CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin,
  };
  const publish = (version: string) => buildStaticDocumentRelease(bucket, url, version, current, render(version), async () => ({
    bytes: new TextEncoder().encode("<html>" + version + "</html>"),
    headers: JSON.stringify({ "content-type": "text/html" }), vary: [],
  }));
  await publish("original");
  const original = (await staticDocumentReleaseStatus(bucket, url))!;
  await publish("latest");
  const latest = (await staticDocumentReleaseStatus(bucket, url))!;
  const manage = workersPublication(environment)!.manageStaticDocument!;
  const rollback = () => manage(url, { operation: "rollback", expectedRevision: latest.revision });
  await assert.rejects(rollback(), /management is unavailable/);
  assert.equal((await staticDocumentReleaseStatus(bucket, url))?.revision, latest.revision);
  const purges: string[][] = [];
  const purge = async ({ tags }: { tags: string[] }) => {
    purges.push(tags);
    return { success: purges.length !== 1 && purges.length !== 3 };
  };
  const run = <T>(action: () => Promise<T>) => runWithWorkersEnvironment(environment, action, undefined, purge);
  await assert.rejects(run(rollback), /did not accept/);
  const pending = (await staticDocumentReleaseStatus(bucket, url))!;
  assert.equal(pending.artifact, original.artifact);
  assert.equal(pending.edgePublishPending, true);
  const worker = createWorkersFetchHandler(async () => new Response("dynamic"));
  const ctx = { cache: { purge } };
  const waiting = await worker(visit("US"), environment, ctx);
  assert.equal(await waiting.text(), "<html>original</html>");
  assert.equal(waiting.headers.get("cache-tag"), null);
  await run(rollback);
  await run(rollback);
  const finished = (await staticDocumentReleaseStatus(bucket, url))!;
  assert.equal(finished.revision, pending.revision);
  assert.equal(finished.edgePublishPending, undefined);
  assert.equal(purges.length, 2);
  assert.deepEqual(purges[0], purges[1]);
  await assert.rejects(run(() => manage(url, { operation: "disable", expectedRevision: latest.revision })), /pointer changed/);
  await assert.rejects(run(() => manage(new URL("/unconfigured", url), { operation: "status" })), /unavailable/);
  const disable = () => manage(url, { operation: "disable", expectedRevision: finished.revision });
  await assert.rejects(run(disable), /did not accept/);
  const stopping = (await staticDocumentReleaseStatus(bucket, url))!;
  assert.equal(stopping.disabled, true);
  assert.equal(stopping.edgePurgePending, true);
  await run(disable);
  const disabled = (await staticDocumentReleaseStatus(bucket, url))!;
  assert.equal(disabled.revision, stopping.revision);
  assert.equal(disabled.disabled, true);
  assert.equal(disabled.edgePurgePending, undefined);
  assert.equal(await (await worker(visit("US"), environment, ctx)).text(), "dynamic");
  await run(() => manage(url, { operation: "restore", expectedRevision: disabled.revision }));
  assert.equal(await (await worker(visit("US"), environment, ctx)).text(), "<html>original</html>");
  assert.deepEqual(purges, Array(5).fill(purges[0]));
});

test("the inline Brotli pilot serves the active release with one R2 read and can return to a JSON pointer", async () => {
  const { bucket, reads, headReads, values, conditionalReads, rangedReads } = bucketFixture();
  const environment = {
    NODE_ENV: "production", STORAGE: bucket, CLOUDFLARE_DOCUMENT_EDGE_HOSTS: url.hostname, CLOUDFLARE_STATIC_DOCUMENT_URLS: address,
    CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address, CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin,
    CLOUDFLARE_STATIC_DOCUMENT_INLINE_BROTLI: "true",
    CLOUDFLARE_STATIC_DOCUMENT_BODY_TTL_MS: "30000",
  };
  const purge = async () => ({ success: true });
  const ctx = { cache: { purge } };
  const html = (version: string) => "<html>" + version + "公開ページ".repeat(2048) + "</html>";
  const publish = (version: string, packed: boolean, settle = async () => {}) => buildStaticDocumentRelease(
    bucket, url, version, current, render(version),
    async () => ({ bytes: new TextEncoder().encode(html(version)), headers: '{"content-type":"text/html"}', vary: [] }),
    settle, packed,
  );
  const worker = createWorkersFetchHandler(async () => new Response("dynamic"));
  const fetchPage = (encoding = "br, gzip", headers?: HeadersInit, env = environment, method = "GET") => worker(
    visit("US", { method, headers: { "accept-encoding": encoding, ...headers } }), env, ctx,
  );
  const decoded = async (res: Response) => brotliDecompressSync(Buffer.from(await res.arrayBuffer())).toString();

  await publish("legacy", false);
  reads.length = 0;
  assert.equal(await decoded(await fetchPage()), html("legacy"));
  assert.equal(reads.length, 2);
  assert.match(reads[0]!, /\/current$/);
  assert.match(reads[1]!, /\/shared\.html\.br$/);
  reads.length = 0;
  const legacyGzip = await fetchPage("gzip");
  assert.equal(gunzipSync(Buffer.from(await legacyGzip.arrayBuffer())).toString(), html("legacy"));
  assert.equal(reads.length, 2);
  assert.deepEqual(rangedReads, [{ key: reads[0], length: 1024 }]);
  const legacy = (await staticDocumentReleaseStatus(bucket, url))!;
  const reject = async () => { throw new Error("purge rejected"); };
  await assert.rejects(publish("packed", true, reject), /purge rejected/);
  const pending = (await staticDocumentReleaseStatus(bucket, url))!;
  reads.length = 0;
  const candidate = await fetchPage();
  assert.equal(candidate.headers.get("cloudflare-cdn-cache-control"), "no-store");
  assert.equal(candidate.headers.get("content-encoding"), "br");
  assert.equal(await decoded(candidate), html("packed"));
  assert.equal(reads.length, 1);
  assert.match(reads[0]!, /\/current$/);

  await publish("packed", true);
  const currentRelease = (await staticDocumentReleaseStatus(bucket, url))!;
  assert.equal(currentRelease.revision, pending.revision);
  assert.equal(currentRelease.edgePublishPending, undefined);
  const active = await fetchPage();
  const tag = active.headers.get("etag")!;
  assert.match(active.headers.get("cache-tag") ?? "", /^sitenera-document-/);
  assert.equal(await decoded(active), html("packed"));
  assert.equal(conditionalReads.at(-1)?.returnedBody, true);
  reads.length = 0;
  const warm = await fetchPage();
  assert.equal(await decoded(warm), html("packed"));
  assert.equal(warm.headers.get("x-sitenera-static-document"), "MEMORY");
  assert.equal(reads.length, 1);
  assert.equal(conditionalReads.at(-1)?.returnedBody, false);
  assert.match(conditionalReads.at(-1)?.key ?? "", /\/current$/);
  const conditionals = conditionalReads.length;
  const bypass = await fetchPage("br", { "cache-control": "no-cache" });
  assert.equal(await decoded(bypass), html("packed"));
  assert.equal(bypass.headers.get("x-sitenera-static-document"), "MISS");
  assert.equal(conditionalReads.length, conditionals);
  reads.length = 0;
  const validated = await fetchPage("br", { "if-none-match": tag });
  assert.equal(validated.status, 304);
  assert.equal(validated.body, null);
  assert.equal(reads.length, 1);
  const alternate = await fetchPage("gzip");
  assert.equal(alternate.headers.get("content-encoding"), "gzip");
  assert.equal(gunzipSync(Buffer.from(await alternate.arrayBuffer())).toString(), html("packed"));
  assert.deepEqual(rangedReads, Array(2).fill({ key: reads[0], length: 1024 }));
  const cold = { ...environment, CLOUDFLARE_STATIC_DOCUMENT_BODY_TTL_MS: "0" };
  reads.length = 0;
  headReads.length = 0;
  const coldValidation = await fetchPage("br", { "if-none-match": tag }, cold);
  assert.equal(coldValidation.status, 304);
  assert.equal(coldValidation.body, null);
  assert.equal(coldValidation.headers.get("cache-tag"), active.headers.get("cache-tag"));
  assert.equal(reads.length, 0);
  assert.equal(headReads.length, 1);
  assert.match(headReads[0]!, /\/current$/);
  const variants = new Map([["br", active], ["gzip", alternate]]);
  for (const [encoding, get] of variants) {
    const headersOnly = await fetchPage(encoding, {}, cold, "HEAD");
    assert.equal(headersOnly.status, 200);
    assert.equal(headersOnly.body, null);
    for (const header of ["content-encoding", "content-type", "etag"]) {
      assert.equal(headersOnly.headers.get(header), get.headers.get(header), header);
    }
  }
  assert.equal(reads.length, 0);
  assert.equal(headReads.length, 3);

  const manage = workersPublication(environment)!.manageStaticDocument!;
  await runWithWorkersEnvironment(environment, () => manage(url, { operation: "rollback", expectedRevision: currentRelease.revision }), undefined, purge);
  assert.equal((await staticDocumentReleaseStatus(bucket, url))?.artifact, legacy.artifact);
  assert.equal(await decoded(await fetchPage()), html("legacy"));
  assert.equal(conditionalReads.at(-1)?.returnedBody, true);
  reads.length = 0;
  headReads.length = 0;
  const changed = await fetchPage("br", { "if-none-match": tag }, cold);
  assert.equal(changed.status, 200);
  assert.equal(await decoded(changed), html("legacy"));
  assert.equal(headReads.length, 1);
  assert.equal(reads.length, 1);
  assert.match(reads[0]!, /\/shared\.html\.br$/);
  const rollback = (await staticDocumentReleaseStatus(bucket, url))!;
  await publish("packed", false);
  const oldReader = JSON.parse(new TextDecoder().decode([...values].find(([key]) => key.endsWith("/current"))![1].bytes));
  assert.equal(oldReader.revision, rollback.revision);
  assert.equal(oldReader.artifact, legacy.artifact);
  assert.equal(await decoded(await fetchPage("br", {}, { ...environment, CLOUDFLARE_STATIC_DOCUMENT_INLINE_BROTLI: "false" })), html("legacy"));
});

test("identical shared HTML keeps the active artifact and its edge cache across publish revisions", async () => {
  for (const packed of [false, true]) {
    const fixture = bucketFixture();
    const writes: string[] = [];
    const bucket: R2Bucket = {
      ...fixture.bucket,
      put(key, data, options) {
        writes.push(key);
        return fixture.bucket.put(key, data, options);
      },
    };
    const environment = {
      NODE_ENV: "production", STORAGE: bucket, CLOUDFLARE_DOCUMENT_EDGE_HOSTS: url.hostname, CLOUDFLARE_STATIC_DOCUMENT_URLS: address,
      CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address, CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin,
      CLOUDFLARE_STATIC_DOCUMENT_INLINE_BROTLI: String(packed),
    };
    let purges = 0;
    const purge = async () => { purges++; };
    const worker = createWorkersFetchHandler(async () => new Response("dynamic"));
    const visitPublished = () => worker(visit("US", { headers: { "accept-encoding": "br" } }), environment,
      { cache: { purge: async () => ({ success: true }) } });
    const publish = (version: string, language: string, isCurrent = current) => buildStaticDocumentRelease(
      bucket, url, version, isCurrent, render("regional"), async () => ({
        bytes: new TextEncoder().encode("<html>公開ページ" + "公開された本文。".repeat(2048) + "</html>"),
        headers: JSON.stringify({ "content-type": "text/html", "content-language": language }), vary: [],
      }), purge, packed,
    );

    await publish("first", "ja");
    const first = (await staticDocumentReleaseStatus(bucket, url))!;
    const firstResponse = await visitPublished();
    await firstResponse.body?.cancel();
    writes.length = 0;
    await publish("next", "ja");
    const next = (await staticDocumentReleaseStatus(bucket, url))!;
    assert.equal(next.revision, first.revision);
    assert.equal(next.artifact, first.artifact);
    assert.equal(next.source, "next:browser-consent");
    assert.equal(purges, 1);
    assert.equal(writes.length, 1);
    assert.match(writes[0]!, /\/current$/);
    const cached = await visitPublished();
    assert.equal(cached.headers.get("etag"), firstResponse.headers.get("etag"));
    assert.equal(cached.headers.get("cache-tag"), firstResponse.headers.get("cache-tag"));
    assert.equal(fixture.values.get(writes[0]!)?.customMetadata?.siteneraRelease !== undefined, packed);
    await cached.body?.cancel();

    writes.length = 0;
    await publish("next", "ja", async () => assert.fail("the same source should not rebuild"));
    assert.deepEqual(writes, []);
    let versionChecks = 0;
    await publish("obsolete", "ja", async () => ++versionChecks === 1);
    assert.deepEqual(writes, []);
    assert.equal((await staticDocumentReleaseStatus(bucket, url))?.source, next.source);

    await publish("changed-headers", "ja-JP");
    assert.equal(purges, 2);
    const latest = (await staticDocumentReleaseStatus(bucket, url))!;
    assert.notEqual(latest.artifact, first.artifact);
    assert.equal(latest.previous, first.artifact);
    const changed = await visitPublished();
    assert.equal(changed.headers.get("content-language"), "ja-JP");
    assert.notEqual(changed.headers.get("etag"), firstResponse.headers.get("etag"));
    await changed.body?.cancel();
  }
});

test("campaign links can reuse published HTML without caching each query or changing fallback URLs", async () => {
  const { bucket, reads } = bucketFixture();
  const environment = {
    NODE_ENV: "production", STORAGE: bucket, CLOUDFLARE_DOCUMENT_EDGE_HOSTS: url.hostname, CLOUDFLARE_STATIC_DOCUMENT_URLS: address,
    CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address, CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin,
    CLOUDFLARE_STATIC_DOCUMENT_CAMPAIGN_URLS: "true",
  };
  const html = '<html lang="ja-JP">Shared release</html>';
  await buildStaticDocumentRelease(bucket, url, "release", current, render("regional"), async () => ({
    bytes: new TextEncoder().encode(html), headers: '{"content-type":"text/html"}', vary: [],
  }));
  const fetch = createWorkersFetchHandler(async request => new Response(request.url));
  const cache = { purge: async () => ({ success: true }) };
  const canonical = await fetch(new Request(address), environment, { cache });
  const etag = canonical.headers.get("etag")!;
  assert.ok(canonical.headers.has("cache-tag"));
  assert.equal(canonical.headers.get("x-sitenera-document-delivery"), "edge-eligible");
  assert.equal(await canonical.text(), html);

  for (const suffix of ["?utm_source=ads&gclid=example", "?utm_medium=email&utm_campaign=a&utm_campaign=b"]) {
    const request = new Request(address + suffix);
    const published = await fetch(request, environment, { cache });
    assert.equal(await published.text(), html);
    assert.equal(published.headers.get("etag"), etag);
    assert.equal(published.headers.get("location"), null);
    assert.equal(published.headers.get("cache-tag"), null);
    assert.equal(published.headers.get("cloudflare-cdn-cache-control"), "no-store");
    assert.equal(published.headers.get("x-sitenera-document-delivery"), "private-static");
    const conditional = await fetch(new Request(request.url, { headers: { "if-none-match": etag } }), environment, { cache });
    assert.equal(conditional.status, 304);
  }

  reads.length = 0;
  for (const suffix of ["?utm_source=ads&page=2", "?utm_source=ads&ticket=preview", "?utm_source=ads&filter=tape"]) {
    const request = new Request(address + suffix);
    assert.equal(await (await fetch(request, environment, { cache })).text(), request.url);
  }
  const campaign = new Request(address + "?utm_source=ads");
  assert.equal(await (await fetch(campaign, { ...environment, CLOUDFLARE_STATIC_DOCUMENT_CAMPAIGN_URLS: undefined }, { cache })).text(), campaign.url);
  assert.equal(reads.length, 0);

  let publishedEnvironment: Record<string, unknown> = environment;
  const forwarded: string[] = [];
  const entries = new Map<string, { headers: Headers; body: ArrayBuffer }>();
  const ctx = { cache, exports: { default: ({ props }: { props: PublishedDocumentProps }) => ({
    async fetch(request: Request) {
      forwarded.push(request.url);
      assert.equal(request.headers.has("cookie"), false);
      const key = request.url + "\0" + props.publishedDocument;
      const cached = entries.get(key);
      if (cached) {
        return new Response(cached.body, { headers: new Headers([...cached.headers, ["cf-cache-status", "HIT"]]) });
      }
      const response = await fetch(request, publishedEnvironment, { cache, props });
      assert.ok(response.headers.has("cache-tag"));
      assert.equal(response.headers.get("x-sitenera-document-delivery"), "loopback-fill");
      entries.set(key, { headers: response.headers, body: await response.clone().arrayBuffer() });
      return response;
    },
  }) } };
  const first = await fetch(campaign, environment, ctx);
  assert.equal(await first.text(), html);
  assert.ok(reads.some(key => key.endsWith("/current")));
  reads.length = 0;
  const hit = await fetch(new Request(address + "?utm_source=elsewhere"), environment, ctx);
  assert.equal(await hit.text(), html);
  assert.equal(hit.headers.get("x-sitenera-static-loopback-cache"), "HIT");
  assert.equal(hit.headers.get("x-sitenera-document-delivery"), "loopback");
  assert.equal(hit.headers.get("etag"), etag);
  assert.equal(hit.headers.get("cache-tag"), null);
  assert.match(hit.headers.get("cache-control") ?? "", /^private/);
  assert.equal(hit.headers.get("location"), null);
  assert.equal(reads.length, 0);
  const unchanged = await fetch(new Request(campaign.url, { headers: { "if-none-match": etag } }), environment, ctx);
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.body, null);
  assert.equal(unchanged.headers.get("x-sitenera-document-delivery"), "loopback");

  publishedEnvironment = { ...environment, CLOUDFLARE_STATIC_WORKERS_CACHE_RETURNING: "true" };
  const returning = await fetch(new Request(campaign.url, { headers: { cookie: "wu_a=visitor" } }), publishedEnvironment, ctx);
  assert.equal(await returning.text(), html);
  assert.equal(returning.headers.get("x-sitenera-static-loopback-cache"), "HIT");
  assert.deepEqual(forwarded, [address, address, address, address]);
  assert.equal(entries.size, 1);
  assert.equal(reads.length, 0);

  const reload = await fetch(new Request(campaign.url, { headers: { "cache-control": "no-cache" } }), environment, ctx);
  assert.equal(await reload.text(), html);
  assert.ok(reads.some(key => key.endsWith("/current")));
  const privateLink = new Request(campaign.url, { headers: { cookie: "account=private" } });
  const preview = new Request(campaign.url + "&ticket=preview");
  for (const request of [privateLink, preview]) {
    assert.equal(await (await fetch(request, publishedEnvironment, ctx)).text(), request.url);
  }
  assert.equal(forwarded.length, 4);

  const direct = { ...publishedEnvironment, CLOUDFLARE_STATIC_DOCUMENT_CAMPAIGN_URLS: "direct" };
  reads.length = 0;
  for (const headers of [new Headers(), new Headers({ cookie: "wu_a=visitor" })]) {
    const response = await fetch(new Request(campaign.url, { headers }), direct, ctx);
    assert.equal(await response.text(), html);
    assert.equal(response.headers.get("x-sitenera-document-delivery"), "private-static");
    assert.equal(response.headers.get("etag"), etag);
  }
  const validated = await fetch(new Request(campaign.url, { headers: { "if-none-match": etag } }), direct, ctx);
  assert.equal(validated.status, 304);
  assert.equal(validated.headers.get("x-sitenera-document-delivery"), "private-static");
  assert.equal(forwarded.length, 4);
  assert.ok(reads.some(key => key.endsWith("/current")));
  assert.equal(await (await fetch(preview, direct, ctx)).text(), preview.url);

  const canonicalReturning = await fetch(new Request(address, { headers: { cookie: "wu_a=visitor" } }), direct, ctx);
  assert.equal(await canonicalReturning.text(), html);
  assert.equal(canonicalReturning.headers.get("x-sitenera-static-loopback-cache"), "HIT");
  assert.equal(forwarded.length, 5);

  const mixed = campaign.url + "&page=2";
  const front = { ...environment, CLOUDFLARE_STATIC_WORKERS_CACHE_CAMPAIGN_URLS: [campaign.url, preview.url, mixed].join(",") };
  const frontResponse = await fetch(campaign, front, ctx);
  assert.equal(await frontResponse.text(), html);
  assert.equal(frontResponse.headers.get("x-sitenera-document-delivery"), "edge-eligible");
  assert.equal(frontResponse.headers.get("cache-tag"), canonical.headers.get("cache-tag"));
  assert.equal(frontResponse.headers.get("etag"), etag);
  assert.equal(frontResponse.headers.get("location"), null);
  assert.equal(forwarded.length, 5);
  const frontValidation = await fetch(new Request(campaign.url, { headers: { "if-none-match": etag } }), front, ctx);
  assert.equal(frontValidation.status, 304);
  assert.equal(frontValidation.headers.get("cache-tag"), canonical.headers.get("cache-tag"));
  for (const request of [preview, new Request(mixed), privateLink,
    new Request(campaign.url, { headers: { authorization: "Bearer session" } })]) {
    const fallback = await fetch(request, front, ctx);
    assert.equal(await fallback.text(), request.url);
    assert.equal(fallback.headers.get("cache-tag"), null);
  }
  const bypass = await fetch(new Request(campaign.url, { headers: { "cache-control": "no-cache" } }), front, ctx);
  assert.equal(await bypass.text(), html);
  assert.equal(bypass.headers.get("cache-tag"), null);
  const otherLink = await fetch(new Request(campaign.url + "&gclid=unique"), front, ctx);
  assert.equal(await otherLink.text(), html);
  assert.equal(otherLink.headers.get("x-sitenera-document-delivery"), "loopback");
  assert.equal(otherLink.headers.get("cache-tag"), null);
  assert.equal(forwarded.length, 6);
});

test("Workers Cache can reuse current consent variants without directly caching visitor or session cookies", async () => {
  const { bucket } = bucketFixture();
  const html = '<html lang="ja-JP" data-consent-version="2">Shared release</html>';
  await buildStaticDocumentRelease(bucket, url, "consent", current, render("regional"), async () => ({
    bytes: new TextEncoder().encode(html), headers: '{"content-type":"text/html"}', vary: [],
  }));
  const environment = {
    STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address, CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address,
    CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin, CLOUDFLARE_STATIC_WORKERS_CACHE_RETURNING: "true",
    CLOUDFLARE_STATIC_WORKERS_CACHE_CONSENT: "true",
  };
  let loopbacks = 0;
  const ctx = { cache: { purge: async () => ({ success: true }) }, exports: { default() { return { async fetch() {
    loopbacks++;
    return new Response(null, { status: 404 });
  } }; } } };
  const fetch = createWorkersFetchHandler(async () => new Response("<html>Application</html>", { headers: { "content-type": "text/html" } }));
  const visitCookie = (cookie: string, headers?: HeadersInit, enabled = environment.CLOUDFLARE_STATIC_WORKERS_CACHE_CONSENT) =>
    fetch(visit("US", { headers: { cookie, ...headers } }), { ...environment, CLOUDFLARE_STATIC_WORKERS_CACHE_CONSENT: enabled }, ctx);
  const canonical = await fetch(visit("US"), environment, ctx);
  const tag = canonical.headers.get("cache-tag");
  assert.ok(tag);
  assert.equal(await canonical.text(), html);
  const accepts = "cms-consent=all.2; wu_consent=" + analyticsConsentCookie(2, true);
  for (const cookie of [accepts, "cms-consent=necessary.2", "wu_consent=" + analyticsConsentCookie(2, false)]) {
    const response = await visitCookie(cookie);
    assert.equal(response.headers.get("x-sitenera-document-delivery"), "edge-eligible");
    assert.equal(response.headers.get("cache-tag"), tag);
    assert.match(response.headers.get("vary") ?? "", /\bCookie\b/);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(await response.text(), html);
  }
  const conditional = await visitCookie(accepts, { "if-none-match": canonical.headers.get("etag")! });
  assert.equal(conditional.status, 304);
  assert.equal(conditional.headers.get("cache-tag"), tag);
  assert.match(conditional.headers.get("vary") ?? "", /\bCookie\b/);
  assert.equal(loopbacks, 0);

  for (const cookie of [
    "cms-consent=all.1", "cms-consent=all.02", "cms-consent=all.2; cms-consent=necessary.2",
    "cms-consent=necessary.2; wu_consent=" + analyticsConsentCookie(2, true),
    "cms-consent=all.2; wu_consent=" + analyticsConsentCookie(1, true), accepts + "; wu_a=visitor",
  ]) {
    const response = await visitCookie(cookie);
    assert.equal(response.headers.get("x-sitenera-document-delivery"), "private-static", cookie);
    assert.equal(response.headers.get("cache-tag"), null);
    assert.equal(await response.text(), html);
  }
  const reload = await visitCookie(accepts, { "cache-control": "no-cache" });
  assert.equal(reload.headers.get("cache-tag"), null);
  await reload.body?.cancel();
  const disabled = await visitCookie(accepts, undefined, "false");
  assert.equal(disabled.headers.get("cache-tag"), null);
  await disabled.body?.cancel();
  const session = await visitCookie(accepts + "; account=private");
  assert.equal(session.headers.get("x-sitenera-document-delivery"), "app");
  assert.equal(await session.text(), "<html>Application</html>");
});

test("Workers Cache marks only eligible shared releases and purges a switched version on retry", async () => {
  const { bucket, reads } = bucketFixture();
  const environment = {
    NODE_ENV: "production", STORAGE: bucket, CLOUDFLARE_DOCUMENT_EDGE_HOSTS: url.hostname, CLOUDFLARE_STATIC_DOCUMENT_URLS: address,
    CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address, CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin,
  };
  const feed = createWorkersFetchHandler(async () => new Response("dynamic", { headers: {
    "cache-control": "public, max-age=600, s-maxage=1200", "cdn-cache-control": "public, max-age=600",
    "content-type": "text/html",
  } }));
  const ctx = { cache: { purge: async () => ({ success: true }) } };
  await buildStaticDocumentRelease(bucket, url, "stable", current, render("regional"), async () => ({
    bytes: new TextEncoder().encode("<html>Shared</html>"),
    headers: JSON.stringify({ "content-type": "text/html" }), vary: [],
  }));
  const response = await feed(visit("US"), environment, ctx);
  assert.match(response.headers.get("cache-control") ?? "", /^max-age=0, s-maxage=1[45], must-revalidate$/);
  const tag = response.headers.get("cache-tag")!;
  assert.match(tag, /^sitenera-document-[0-9a-f]{64}$/);
  assert.equal(response.headers.get("x-sitenera-static-browser-consent"), null);
  const vary = response.headers.get("vary")!.toLowerCase().split(/,\s*/);
  for (const header of ["host", "cookie", "authorization", "origin", "range", "x-cms-fragment", "x-sitenera-warm-document", "if-match", "accept-encoding"]) {
    assert.ok(vary.includes(header), header);
  }
  assert.ok(!vary.includes("accept"));
  const wildcard = { ...environment, CLOUDFLARE_STATIC_DOCUMENT_URLS: url.origin + "/*" };
  const htmlRequest = visit("US", { headers: { accept: "text/html" } });
  const html = await feed(htmlRequest, wildcard, ctx);
  const jsonRequest = visit("US", { headers: { accept: "application/json" } });
  const wildcardVary = html.headers.get("vary")!.split(/,\s*/);
  assert.ok(wildcardVary.some(name => htmlRequest.headers.get(name) !== jsonRequest.headers.get(name)));
  assert.equal(html.headers.get("cache-tag"), tag);
  await html.body?.cancel();
  const dynamic = await feed(jsonRequest, wildcard, ctx);
  assert.equal(await dynamic.text(), "dynamic");
  assert.equal(dynamic.headers.get("cloudflare-cdn-cache-control"), "no-store");
  assert.equal(dynamic.headers.get("x-sitenera-document-delivery"), "app");
  const api = createWorkersFetchHandler(async () => Response.json({ ok: true }));
  const json = await api(new Request(new URL("/_/public/test", url)), wildcard, ctx);
  assert.equal(json.headers.get("x-sitenera-document-delivery"), null);
  const etag = response.headers.get("etag")!;
  const wildcardValidation = await feed(visit("US", { headers: { accept: "text/html", "if-none-match": etag } }), wildcard, ctx);
  assert.equal(wildcardValidation.status, 304);
  assert.equal(wildcardValidation.headers.get("vary"), html.headers.get("vary"));
  const validate = (additional: HeadersInit = {}) => {
    const headers = new Headers(additional);
    if (!headers.has("if-none-match")) headers.set("if-none-match", etag);
    return feed(visit("US", { headers }), environment, ctx);
  };
  reads.length = 0;
  const validated = await validate();
  assert.equal(validated.status, 304);
  assert.equal(validated.body, null);
  assert.match(validated.headers.get("cache-control") ?? "", /^max-age=0, s-maxage=1[45], must-revalidate$/);
  for (const header of ["cloudflare-cdn-cache-control", "cache-tag", "etag", "vary"]) {
    assert.equal(validated.headers.get(header), response.headers.get(header), header);
  }
  assert.equal(reads.length, 1);
  assert.match(reads[0]!, /\/current$/);
  const privateValidationHeaders: HeadersInit[] = [
    { "cache-control": "no-cache" }, { cookie: "wu_a=visitor" }, { "if-none-match": "*" },
  ];
  for (const headers of privateValidationHeaders) {
    const privateValidation = await validate(headers);
    assert.equal(privateValidation.status, 304);
    assert.equal(privateValidation.headers.get("cache-tag"), null);
    assert.equal(privateValidation.headers.get("cloudflare-cdn-cache-control"), "no-store");
  }
  const privateRequestHeaders: HeadersInit[] = [
    { cookie: "account=private" }, { cookie: "wu_a=visitor; cms-consent=all.2" },
    { origin: "https://other.example" }, { authorization: "Bearer session" },
    { "x-cms-fragment": "main" }, { "x-sitenera-warm-document": "1" }, { "cache-control": "no-cache" },
  ];
  for (const headers of privateRequestHeaders) {
    const blocked = await feed(visit("US", { headers }), environment, ctx);
    assert.equal(blocked.headers.get("cloudflare-cdn-cache-control"), "no-store");
    assert.equal(blocked.headers.get("cdn-cache-control"), null);
    assert.match(blocked.headers.get("cache-control") ?? "", /^private(?:,|$)/);
    assert.doesNotMatch(blocked.headers.get("cache-control") ?? "", /\bpublic\b/);
    assert.doesNotMatch(blocked.headers.get("cache-control") ?? "", /\bs-maxage\b/);
    if (await blocked.text() === "dynamic") assert.equal(blocked.headers.get("cache-control"), "private, max-age=600");
  }
  const noPurge = await feed(visit("US"), environment);
  assert.equal(noPurge.headers.get("cloudflare-cdn-cache-control"), "no-store");
  await assert.rejects(buildStaticDocumentRelease(bucket, url, "version", current, render("regional"), async () => ({
    bytes: new TextEncoder().encode("<html>New release</html>"),
    headers: JSON.stringify({ "content-type": "text/html" }), vary: [],
  }), async () => { throw new Error("temporary purge failure"); }, false, { pages: () => 1 }), /temporary purge failure/);
  const pending = await staticDocumentReleaseStatus(bucket, url);
  assert.equal(pending?.edgePublishPending, true);
  const pendingResponse = await validate();
  assert.equal(pendingResponse.status, 200);
  assert.equal(await pendingResponse.text(), "<html>New release</html>");
  assert.equal(pendingResponse.headers.get("cache-tag"), null);
  assert.equal(pendingResponse.headers.get("cloudflare-cdn-cache-control"), "no-store");
  const pendingTag = pendingResponse.headers.get("etag")!;
  assert.notEqual(pendingTag, etag);
  const pendingValidation = await validate({ "if-none-match": pendingTag });
  assert.equal(pendingValidation.status, 304);
  assert.equal(pendingValidation.headers.get("cache-tag"), null);
  assert.equal(pendingValidation.headers.get("cloudflare-cdn-cache-control"), "no-store");
  const publication = workersPublication(environment)!;
  const publish = () => publication.publishWarmedDocument!(url, "version", current, new AbortController().signal);
  const rejectPurge = async () => ({ success: false, errors: [{ code: 1015, message: "Rate limited" }] });
  await assert.rejects(runWithWorkersEnvironment(environment, publish, undefined, rejectPurge), /did not accept/);
  const purges: string[][] = [];
  const observe = async ({ tags }: { tags: string[] }) => {
    purges.push(tags);
    return { success: true };
  };
  await runWithWorkersEnvironment(environment, publish, undefined, observe);
  const published = await staticDocumentReleaseStatus(bucket, url);
  assert.equal(published?.revision, pending?.revision);
  assert.equal(published?.edgePublishPending, undefined);
  const cached = await feed(visit("US"), environment, ctx);
  assert.equal(await cached.text(), "<html>New release</html>");
  assert.equal(cached.headers.get("cache-tag"), tag);
  assert.equal((await validate({ "if-none-match": pendingTag })).headers.get("cache-tag"), tag);
  await runWithWorkersEnvironment(environment, publish, undefined, observe);
  assert.deepEqual(purges, [[tag]]);
  const requestRetirement = createWorkersFetchHandler(async () => {
    await publication.retireObsoleteStaticDocument!(url, current);
    return new Response(null, { status: 204 });
  });
  const reconcile = () => new Request(new URL("/_/admin/example", url), { method: "POST" });
  await assert.rejects(requestRetirement(reconcile(), environment, { cache: { purge: rejectPurge } }), /did not accept/);
  const retired = await staticDocumentReleaseStatus(bucket, url);
  assert.equal(retired?.artifact, null);
  assert.equal(retired?.edgePurgePending, true);
  assert.equal((await requestRetirement(reconcile(), environment, { cache: { purge: observe } })).status, 204);
  await runWithWorkersEnvironment(environment, () => publication.retireObsoleteStaticDocument!(url, current), undefined, observe);
  const settled = await staticDocumentReleaseStatus(bucket, url);
  assert.equal(settled?.revision, retired?.revision);
  assert.equal(settled?.artifact, null);
  assert.equal(settled?.edgePurgePending, undefined);
  assert.deepEqual(purges, [[tag], [tag]]);
});

test("a failed shared purge leaves every page pending and retry finishes the same revisions", async () => {
  const { bucket } = bucketFixture();
  const pages = [url, new URL("/ja-jp/about", url), new URL("/ja-jp/application", url)];
  const addresses = pages.map(page => page.href).join(",");
  const environment = {
    NODE_ENV: "production", STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: addresses, CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: addresses,
    CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin, CLOUDFLARE_DOCUMENT_EDGE_HOSTS: url.hostname,
  };
  for (const page of pages) {
    await assert.rejects(buildStaticDocumentRelease(bucket, page, "batch", current, render("regional"), async () => ({
      bytes: new TextEncoder().encode("<html>Ready</html>"),
      headers: '{"content-type":"text/html"}', vary: [],
    }), async () => { throw new Error("publish pending"); }), /publish pending/);
  }
  const status = () => Promise.all(pages.map(page => staticDocumentReleaseStatus(bucket, page)));
  const pending = await status();
  assert.ok(pending.every(release => release?.edgePublishPending));
  const publication = workersPublication(environment)!;
  const calls: string[][] = [];
  const retry = (success: boolean) => runWithWorkersEnvironment(environment, () => Promise.allSettled(
    pages.map(page => publication.publishWarmedDocument!(page, "batch", current, new AbortController().signal)),
  ), undefined, batchWorkersCachePurge(async ({ tags }) => {
    calls.push(tags);
    return { success };
  }));
  const rejected = await retry(false);
  assert.ok(rejected.every(result => result.status === "rejected" && /did not accept/.test(String(result.reason))));
  assert.deepEqual(await status(), pending);
  const completed = await retry(true);
  assert.ok(completed.every(result => result.status === "fulfilled"));
  assert.equal(calls.length, 2);
  assert.equal(new Set(calls[0]).size, pages.length);
  assert.deepEqual(new Set(calls[1]), new Set(calls[0]));
  const published = await status();
  assert.deepEqual(published.map(release => release?.revision), pending.map(release => release?.revision));
  assert.ok(published.every(release => release?.artifact && !release.edgePublishPending));
});

test("a superseded in-flight Worker response cannot refill the shared cache", { timeout: 5000 }, async t => {
  for (const operation of ["publish", "rollback", "retire"] as const) {
    await t.test(operation, async () => {
      const { bucket, reads } = bucketFixture();
      const artifactOpened = Promise.withResolvers<void>();
      const resumeBody = Promise.withResolvers<void>();
      let holdArtifact: string | undefined;
      let purges = 0;
      const store = { ...bucket, async get(key: string, options?: Parameters<typeof bucket.get>[1]) {
        const object = await bucket.get(key, options);
        if (holdArtifact && key.endsWith(`/${holdArtifact}/shared.html`)) {
          artifactOpened.resolve();
          await resumeBody.promise;
        }
        return object;
      } };
      const purge = async () => { purges++; };
      const publish = (edition: string) => buildStaticDocumentRelease(store, url, edition, current, render("regional"), async () => ({
        bytes: new TextEncoder().encode(`<html>${edition}</html>`), headers: '{"content-type":"text/html"}', vary: [],
      }), purge);
      if (operation === "rollback") await publish("previous");
      const first = await publish("old");
      assert.ok(first);
      holdArtifact = first;
      const environment = {
        STORAGE: store, CLOUDFLARE_STATIC_DOCUMENT_URLS: address,
        CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address, CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin,
      };
      const feed = createWorkersFetchHandler(async () => new Response("fallback", { headers: { "content-type": "text/html" } }));
      const serve = () => feed(visit("US"), environment, { cache: { purge: async () => ({ success: true }) } });
      const slow = serve();
      await artifactOpened.promise;
      try {
        const previousPurges = purges;
        if (operation === "publish") await publish("new");
        else if (operation === "rollback") await switchStaticDocumentRelease(store, url, "previous", { expectedRevision: first, purge });
        else await retireObsoleteStaticDocument(store, url, current, purge);
        assert.equal(purges, previousPurges + 1);
        reads.length = 0;
        const fresh = await serve();
        const expectedBody = { publish: "<html>new</html>", rollback: "<html>previous</html>", retire: "fallback" }[operation];
        assert.equal(await fresh.text(), expectedBody);
        assert.equal(fresh.headers.has("cache-tag"), operation !== "retire");
        assert.equal(reads.filter(key => key.endsWith("/current")).length, 1);
      } finally {
        resumeBody.resolve();
      }
      const outdated = await slow;
      assert.equal(await outdated.text(), "<html>old</html>");
      assert.equal(outdated.headers.get("cache-tag"), null);
      assert.equal(outdated.headers.get("cloudflare-cdn-cache-control"), "no-store");
    });
  }
});

test("a late fill in another isolate only receives the remaining freshness budget", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
  const { bucket } = bucketFixture();
  const publish = (edition: string, purge: () => Promise<void>) =>
    buildStaticDocumentRelease(bucket, url, edition, current, render("regional"), async () => ({
      bytes: new TextEncoder().encode(`<html>${edition}</html>`),
      headers: '{"content-type":"text/html"}', vary: [],
    }), purge);
  const previous = await publish("old", async () => {});
  assert.ok(previous);
  const feed = createWorkersFetchHandler(async () => new Response("fallback"));
  const environment = {
    CLOUDFLARE_STATIC_DOCUMENT_URLS: address, CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address,
    CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin, CLOUDFLARE_STATIC_WORKERS_CACHE_TTL_SECONDS: "120",
  };
  const ctx = { cache: { purge: async () => ({ success: true }) } };
  const start = () => {
    const opened = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const store = { ...bucket, async get(key: string, options?: Parameters<typeof bucket.get>[1]) {
      const result = await bucket.get(key, options);
      if (key.endsWith(`/${previous}/shared.html`)) {
        opened.resolve();
        await resume.promise;
      }
      return result;
    } };
    return { opened, resume, response: feed(visit("US"), { ...environment, STORAGE: store }, ctx) };
  };
  const delayed = start();
  const expired = start();
  await Promise.all([delayed.opened.promise, expired.opened.promise]);
  try {
    await assert.rejects(publish("new", async () => { throw new Error("purge failed"); }), /purge failed/);
    const pending = await feed(visit("US"), { ...environment, STORAGE: bucket }, ctx);
    assert.equal(await pending.text(), "<html>new</html>");
    assert.equal(pending.headers.get("cloudflare-cdn-cache-control"), "no-store");

    t.mock.timers.tick(61_500);
    delayed.resume.resolve();
    const older = await delayed.response;
    assert.equal(await older.text(), "<html>old</html>");
    assert.equal(older.headers.get("cache-control"), "max-age=0, s-maxage=58, must-revalidate");
    assert.ok(older.headers.has("cache-tag"));

    t.mock.timers.tick(58_500);
    expired.resume.resolve();
    const tooLate = await expired.response;
    assert.equal(await tooLate.text(), "<html>old</html>");
    assert.equal(tooLate.headers.get("cloudflare-cdn-cache-control"), "no-store");
    assert.equal(tooLate.headers.get("cache-tag"), null);
    assert.equal(tooLate.headers.get("x-sitenera-static-browser-consent-expires"), null);

    await publish("new", async () => {});
    const fresh = await feed(visit("US"), { ...environment, STORAGE: bucket }, ctx);
    assert.equal(await fresh.text(), "<html>new</html>");
    assert.equal(fresh.headers.get("cache-control"), "max-age=0, s-maxage=120, must-revalidate");
  } finally {
    delayed.resume.resolve();
    expired.resume.resolve();
    await Promise.allSettled([delayed.response, expired.response]);
  }
});

test("cookie-bearing visitors share immutable HTML across delivery and rollback", async () => {
  const { bucket, reads } = bucketFixture();
  const environment = {
    STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address,
    CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address, CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin,
    CLOUDFLARE_STATIC_DOCUMENT_HEAD_TTL_MS: "5000", CLOUDFLARE_STATIC_DOCUMENT_BODY_TTL_MS: "30000",
  };
  const feed = createWorkersFetchHandler(async () => new Response("SSR"));
  const ctx = { cache: { purge: async () => undefined } };
  const publish = (version: string) => buildStaticDocumentRelease(bucket, url, version, current, render(version), async () => ({
    bytes: new TextEncoder().encode(`<html>${version}</html>`),
    headers: JSON.stringify({ "content-type": "text/html" }), vary: [],
  }));
  const request = (visitor: string) => visit("DE", { headers: { cookie: `wu_a=${visitor}; cms-consent=all.2` } });
  const first = await publish("first");
  reads.length = 0;
  for (let visitor = 0; visitor < 16; visitor++) {
    const response = await feed(request(String(visitor)), environment, ctx);
    assert.equal(await response.text(), "<html>first</html>");
    assert.equal(response.headers.get("cloudflare-cdn-cache-control"), "no-store");
    assert.equal(response.headers.get("cache-control"), "private, no-cache");
    assert.equal(response.headers.get("cache-tag"), null);
  }
  assert.equal(reads.filter(key => key.endsWith("/current")).length, 16);
  assert.equal(reads.filter(key => key.includes(`/${first}/shared.html`)).length, 1);

  await publish("second");
  assert.equal(await (await feed(request("next"), environment, ctx)).text(), "<html>second</html>");
  await switchStaticDocumentRelease(bucket, url, "previous");
  reads.length = 0;
  assert.equal(await (await feed(request("returning"), environment, ctx)).text(), "<html>first</html>");
  assert.equal(await (await feed(request("another"), environment, ctx)).text(), "<html>first</html>");
  assert.equal(reads.filter(key => key.endsWith("/current")).length, 2);
  assert.equal(reads.filter(key => key.includes(`/${first}/shared.html`)).length, 1);
});

test("returning visitor loopback shares public bytes and keeps the original request on fallback", async () => {
  const { bucket, reads } = bucketFixture();
  const environment = {
    NODE_ENV: "production", STORAGE: bucket, CLOUDFLARE_DOCUMENT_EDGE_HOSTS: url.hostname, CLOUDFLARE_STATIC_DOCUMENT_URLS: address,
    CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address, CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin,
    CLOUDFLARE_STATIC_WORKERS_CACHE_RETURNING: "true",
  };
  const feed = createWorkersFetchHandler(async request => new Response(request.headers.get("cookie")));
  const html = `<html>${"公開".repeat(4000)}</html>`;
  await buildStaticDocumentRelease(bucket, url, "shared", current, render("shared"), async () => ({
    bytes: new TextEncoder().encode(html), headers: JSON.stringify({ "content-type": "text/html" }), vary: [],
  }));
  const entries = new Map<string, { headers: Headers; body: ArrayBuffer }>();
  const purge = async ({ tags }: { tags: string[] }) => {
    for (const [key, response] of entries) {
      if (tags.includes(response.headers.get("cache-tag") ?? "")) entries.delete(key);
    }
    return { success: true };
  };
  let forwarded = 0;
  let cancelled = 0;
  let nativeValidated = 0;
  let fail = false;
  let wrongValidator = false;
  const ctx = { cache: { purge }, exports: { default: ({ props }: { props: PublishedDocumentProps }) => ({
    async fetch(request: Request) {
      forwarded++;
      assert.equal(request.headers.get("accept-encoding"), props.publishedDocument);
      assert.ok([...request.headers.keys()].every(name => name === "accept-encoding" || name === "if-none-match"));
      assert.notEqual(request.headers.get("if-none-match"), "*");
      if (fail) throw new Error("Loopback unavailable");
      if (wrongValidator) return new Response(null, { status: 304, headers: { etag: '"obsolete-loopback"' } });
      const cached = entries.get(props.publishedDocument);
      if (cached) {
        const headers = new Headers([...cached.headers, ["cf-cache-status", "HIT"]]);
        if (ifNoneMatchMatches(request.headers.get("if-none-match"), headers.get("etag")!)) {
          nativeValidated++;
          return new Response(null, { status: 304, headers });
        }
        const body = new ReadableStream({
          pull(controller) { controller.enqueue(new Uint8Array(cached.body)); controller.close(); },
          cancel() { cancelled++; },
        }, { highWaterMark: 0 });
        return new Response(body, { headers });
      }
      const response = await feed(request, environment, { cache: { purge }, props });
      if (response.status !== 200) return response;
      assert.equal(response.headers.get("content-type"), "application/octet-stream");
      assert.equal(response.headers.has("content-encoding"), false);
      entries.set(props.publishedDocument, { headers: response.headers, body: await response.clone().arrayBuffer() });
      return response;
    },
  }) } };
  const request = (cookie: string, headers?: HeadersInit) => visit("DE", { headers: { cookie, ...headers } });
  reads.length = 0;
  let etag = "";
  for (const visitor of ["first", "second"]) {
    const response = await feed(request(`wu_a=${visitor}`, { "accept-encoding": "gzip" }), environment, ctx);
    assert.equal(gunzipSync(Buffer.from(await response.arrayBuffer())).toString(), html);
    assert.equal(response.headers.get("content-encoding"), "gzip");
    assert.equal(response.headers.get("content-type"), "text/html");
    assert.equal(response.headers.get("x-sitenera-loopback-encoding"), null);
    assert.equal(response.headers.get("cache-tag"), null);
    assert.match(response.headers.get("cache-control") ?? "", /^private/);
    etag = response.headers.get("etag") ?? "";
    if (visitor === "second") assert.equal(response.headers.get("x-sitenera-static-loopback-cache"), "HIT");
  }
  assert.equal(reads.filter(key => key.endsWith("/current")).length, 1);
  assert.equal(forwarded, 2);
  assert.equal(entries.size, 1);
  assert.equal(await (await feed(request("account=personal"), environment, ctx)).text(), "account=personal");
  assert.equal(await (await feed(request("wu_a=reload", { "cache-control": "no-cache" }), environment, ctx)).text(), html);
  assert.equal(forwarded, 2);

  assert.match(etag, /^W\//);
  const cachedEnvelope = entries.get("gzip")!;
  reads.length = 0;
  const revalidated = await feed(visit("DE", { headers: { "if-none-match": etag } }), environment,
    { cache: { purge }, props: { publishedDocument: "gzip" } });
  assert.equal(revalidated.status, 304);
  assert.equal(revalidated.body, null);
  assert.match(revalidated.headers.get("cache-control") ?? "", /^max-age=0, s-maxage=1[45], must-revalidate, no-transform$/);
  for (const header of ["cache-tag", "etag", "vary"]) {
    assert.equal(revalidated.headers.get(header), cachedEnvelope.headers.get(header), header);
  }
  assert.equal(revalidated.headers.get("content-type"), null);
  assert.equal(revalidated.headers.get("x-sitenera-loopback-encoding"), null);
  assert.equal(reads.length, 1);
  assert.match(reads[0]!, /\/current$/);

  reads.length = 0;
  for (const validator of [etag, '"older", ' + etag.slice(2), "*"]) {
    const response = await feed(request("wu_a=conditional", { "accept-encoding": "gzip", "if-none-match": validator }), environment, ctx);
    assert.equal(response.status, 304);
    assert.equal(response.body, null);
    assert.equal(response.headers.get("etag"), etag);
    assert.equal(response.headers.get("content-encoding"), null);
    assert.equal(response.headers.get("cache-control"), "private, no-cache");
    assert.equal(response.headers.get("x-sitenera-static-loopback-cache"), "HIT");
  }
  assert.equal(nativeValidated, 2);
  assert.equal(cancelled, 1);
  const changed = await feed(request("wu_a=conditional", { "accept-encoding": "gzip", "if-none-match": '"older"' }), environment, ctx);
  assert.equal(changed.status, 200);
  assert.equal(gunzipSync(Buffer.from(await changed.arrayBuffer())).toString(), html);
  assert.equal(reads.length, 0);
  assert.equal(entries.size, 1);
  assert.equal(forwarded, 6);
  const refresh = await feed(request("wu_a=refresh", { "accept-encoding": "gzip", "cache-control": "no-cache", "if-none-match": etag }), environment, ctx);
  assert.equal(refresh.status, 304);
  assert.equal(reads.filter(key => key.endsWith("/current")).length, 1);
  assert.equal(forwarded, 6);

  entries.clear();
  reads.length = 0;
  const cold = await feed(request("wu_a=conditional", { "accept-encoding": "gzip", "if-none-match": etag }), environment, ctx);
  assert.equal(cold.status, 304);
  assert.equal(cold.body, null);
  assert.equal(cold.headers.get("etag"), etag);
  assert.equal(cold.headers.get("content-type"), null);
  assert.equal(cold.headers.get("cache-tag"), null);
  assert.equal(reads.length, 1);
  assert.match(reads[0]!, /\/current$/);
  assert.equal(entries.size, 0);

  wrongValidator = true;
  const mismatched = await feed(request("wu_a=conditional", { "accept-encoding": "gzip", "if-none-match": etag }), environment, ctx);
  assert.equal(mismatched.status, 304);
  assert.equal(mismatched.headers.get("etag"), etag);
  wrongValidator = false;

  const brotli = await feed(request("wu_a=brotli", { "accept-encoding": "gzip, br" }), environment, ctx);
  assert.equal(brotli.headers.get("content-encoding"), "br");
  assert.equal(brotliDecompressSync(Buffer.from(await brotli.arrayBuffer())).toString(), html);
  const brotliHit = await feed(request("wu_a=brotli-hit", { "accept-encoding": "gzip, br" }), environment, ctx);
  assert.equal(brotliHit.headers.get("x-sitenera-static-loopback-cache"), "HIT");
  assert.equal(brotliHit.headers.get("etag"), brotli.headers.get("etag"));
  await brotliHit.arrayBuffer();

  fail = true;
  assert.equal(await (await feed(request("wu_a=failed"), environment, ctx)).text(), html);
  fail = false;
  const publication = workersPublication(environment)!;
  await runWithWorkersEnvironment(environment, () => publication.retireObsoleteStaticDocument!(url, current), undefined, purge);
  assert.equal(entries.size, 0);
  assert.equal(await (await feed(request("wu_a=after-retirement"), environment, ctx)).text(), "wu_a=after-retirement");
});

test("retiring an obsolete static route lets SSR handle it and permits a future release", async () => {
  const { bucket } = bucketFixture();
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address, CLOUDFLARE_STATIC_DOCUMENT_HEAD_TTL_MS: 5000 };
  const feed = createWorkersFetchHandler(async () => new Response(null, { status: 301, headers: { location: "/new" } }));
  const first = await buildStaticDocumentRelease(bucket, url, "old-path", current, render("old"));
  assert.match(await (await feed(visit("US"), environment)).text(), /old-US/);
  await retireObsoleteStaticDocument(bucket, url, async () => false);
  assert.equal((await staticDocumentReleaseStatus(bucket, url))?.artifact, first);
  await retireObsoleteStaticDocument(bucket, url, async () => true);
  const retired = await staticDocumentReleaseStatus(bucket, url);
  assert.equal(retired?.artifact, null);
  assert.equal(retired?.previous, first);
  const next = await feed(visit("US"), environment);
  assert.equal(next.status, 301);
  assert.equal(next.headers.get("location"), "/new");
  await buildStaticDocumentRelease(bucket, url, "restored-path", current, render("restored"));
  assert.match(await (await feed(visit("US"), environment)).text(), /restored-US/);
});

test("the Worker falls back to uncached SSR on missing or unreadable static artifacts", async () => {
  const { bucket, values } = bucketFixture();
  const edition = await buildStaticDocumentRelease(bucket, url, "one", current, render("one"));
  const artifact = [...values.keys()].find(key => key.endsWith(edition + "/open.html"))!;
  const saved = values.get(artifact)!;
  let renders = 0;
  const feed = createWorkersFetchHandler(async request => {
    renders++;
    return new Response(request.method === "HEAD" ? null : "SSR", { headers: {
      "cache-control": "public, max-age=300", "cdn-cache-control": "public, max-age=300",
      "cloudflare-cdn-cache-control": "public, max-age=300", "surrogate-control": "max-age=300",
      "set-cookie": "wu_a=visitor", "content-type": "text/html",
    } });
  });
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address };
  assert.match(await (await feed(visit("US"), environment)).text(), /one-US/);
  assert.equal(renders, 0);
  await bucket.delete(artifact);
  const fallback = await feed(visit("US"), environment);
  assert.equal(fallback.status, 200);
  assert.equal(await fallback.text(), "SSR");
  assert.equal(fallback.headers.get("cache-control"), "no-store");
  assert.equal(fallback.headers.get("x-sitenera-static-document"), "FALLBACK");
  assert.equal(fallback.headers.get("set-cookie"), "wu_a=visitor");
  for (const name of ["cdn-cache-control", "cloudflare-cdn-cache-control", "surrogate-control"]) assert.equal(fallback.headers.get(name), null);
  const pilotFallback = await feed(visit("US"), { ...environment, CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin });
  assert.equal(pilotFallback.headers.get("x-sitenera-document-delivery"), "app-fallback");
  assert.equal(await pilotFallback.text(), "SSR");
  const brokenBucket = { ...bucket, async get() { throw new Error("Storage is unavailable"); } };
  const head = await feed(visit("US", { method: "HEAD" }), { ...environment, STORAGE: brokenBucket });
  assert.equal(head.body, null);
  assert.equal(head.headers.get("x-sitenera-static-document"), "FALLBACK");
  values.set(artifact, saved);
  assert.match(await (await feed(visit("US"), environment)).text(), /one-US/);
  assert.equal(renders, 3);
});

test("static route samples distinguish request bypass, missing data and application cache hits without logging request values", async t => {
  const { bucket } = bucketFixture();
  const telemetry = t.mock.method(console, "info", () => {});
  const environment = {
    STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address, CLOUDFLARE_STATIC_ROUTE_SAMPLE_RATE: "1",
  };
  const handler = createWorkersFetchHandler(async () => new Response("app", { headers: { "x-sitenera-edge-cache": "HIT" } }));
  const sample = () => telemetry.mock.calls.at(-1)?.arguments[0];
  const request = (target = address, init?: RequestInit) => Object.assign(new Request(target, init), { cf: { country: "US", colo: "NRT" } });
  assert.equal(await (await handler(request(), environment)).text(), "app");
  const first = sample();
  assert.match(first.routeId, /^[a-f0-9]{64}$/);
  assert.deepEqual({ ...first, durationMs: 0, routeId: "" }, {
    event: "cms_static_route_delivery", routeId: "", sampleRate: 1, colo: "NRT", delivery: "application",
    status: 200, durationMs: 0, reason: "missing-pointer", appCache: "HIT",
  });
  await handler(request(address + "?ticket=private-value"), environment);
  assert.equal(sample().reason, "query");
  await handler(request(address, { headers: { authorization: "Bearer private-value" } }), environment);
  assert.equal(sample().reason, "request-policy");
  assert.equal(sample().routeId, first.routeId);
  const edition = await buildStaticDocumentRelease(bucket, url, "tracked", current, render("tracked"));
  const published = await handler(request(), environment);
  assert.match(await published.text(), /tracked-US/);
  assert.equal(sample().delivery, "published");
  assert.equal(sample().source, "MISS");
  assert.equal(sample().encoding, "identity");
  const broken = { ...bucket, async get() { throw new Error("private-value"); } };
  await handler(request(), { ...environment, STORAGE: broken });
  assert.equal(sample().reason, "storage-error");
  const key = "static-document/v1/" + first.routeId + "/" + edition + "/open.html";
  await bucket.delete(key);
  assert.equal((await handler(request(), environment)).headers.get("x-sitenera-static-document"), "FALLBACK");
  assert.equal(sample().reason, "missing-artifact");
  await publishStaticOriginInventory(bucket, 1, { origins: [url.origin], addresses: [] });
  await handler(request(), { ...environment, CLOUDFLARE_STATIC_DOCUMENT_URLS: url.origin + "/*" });
  assert.equal(sample().reason, "inventory-negative");
  const size = telemetry.mock.callCount();
  await handler(request(url.origin + "/_/admin?token=private-value"), environment);
  await handler(request(), { ...environment, CLOUDFLARE_STATIC_ROUTE_SAMPLE_RATE: "0" });
  assert.equal(telemetry.mock.callCount(), size);
  assert.doesNotMatch(JSON.stringify(telemetry.mock.calls.map(call => call.arguments)), /private-value|ja-jp/);
});

test("concurrent immutable body misses share the R2 read while the first response streams", async () => {
  const { bucket, reads } = bucketFixture();
  const first = await buildStaticDocumentRelease(bucket, url, "one", current, renderCompressible("one"));
  const stalled = Promise.withResolvers<void>();
  const deferred: Promise<unknown>[] = [];
  const store = {
    ...bucket,
    async get(key: string, options?: Parameters<typeof bucket.get>[1]) {
      const object = await bucket.get(key, options);
      if (!key.endsWith(`/${first}/open.html.gz`) || !object?.body) return object;
      const reader = object.body.getReader();
      return { ...object, body: new ReadableStream<Uint8Array>({
        async pull(controller) {
          await stalled.promise;
          const chunk = await reader.read();
          if (chunk.done) controller.close();
          else controller.enqueue(chunk.value);
        },
      }) };
    },
  };
  const request = () => serveDocumentRelease(new Request(address, { headers: { "accept-encoding": "gzip" } }), url, store, async () => "open", {
    openCache: async () => undefined, headTtlMs: 0, bodyTtlMs: 5_000, defer: promise => deferred.push(promise),
  });
  const text = async (response: Response | undefined) => {
    assert.ok(response);
    assert.equal(response.headers.get("content-encoding"), "gzip");
    return gunzipSync(Buffer.from(await response.arrayBuffer())).toString();
  };
  reads.length = 0;
  try {
    const leader = await request();
    assert.equal(leader?.headers.get("x-sitenera-static-document"), "MISS");
    const followers = Array.from({ length: 8 }, request);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(reads.filter(key => key.endsWith(`/${first}/open.html.gz`)).length, 1);
    const next = await buildStaticDocumentRelease(store, url, "two", current, renderCompressible("two"));
    assert.ok(next && next !== first);
    assert.match(await text(await request()), /two-US/);
    stalled.resolve();
    assert.match(await text(leader), /one-US/);
    for (const response of await Promise.all(followers)) {
      assert.equal(response?.headers.get("x-sitenera-static-document"), "MEMORY");
      assert.match(await text(response), /one-US/);
    }
    assert.equal(reads.filter(key => key.endsWith(`/${first}/open.html.gz`)).length, 1);
  } finally {
    stalled.resolve();
    await Promise.all(deferred);
  }
});

test("a cold isolate shares one Cache API body lookup across concurrent compressed document hits", async () => {
  const { bucket, reads } = bucketFixture();
  await buildStaticDocumentRelease(bucket, url, "one", current, renderCompressible("one"));
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const deferred: Promise<unknown>[] = [];
  let matches = 0;
  let entry: { bytes: ArrayBuffer; headers: Headers } | undefined;
  const openCache = async () => ({
    async match() {
      if (!entry) return;
      matches++;
      entered.resolve();
      await release.promise;
      return new Response(entry.bytes, { headers: entry.headers });
    },
    async put(_request: RequestInfo | URL, response: Response) {
      entry = { bytes: await response.arrayBuffer(), headers: response.headers };
    },
  });
  const serve = (withMemory: boolean) => serveDocumentRelease(new Request(address, { headers: { "accept-encoding": "gzip" } }),
    url, bucket, async () => "open", { openCache, bodyTtlMs: withMemory ? 5_000 : 0,
      defer: withMemory ? promise => deferred.push(promise) : undefined });
  const seed = await serve(false);
  assert.ok(seed && entry);
  const expected = Buffer.from(await seed.arrayBuffer());
  reads.length = 0;
  const requests = Array.from({ length: 12 }, () => serve(true));
  let pendingMatches: number;
  try {
    await entered.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    pendingMatches = matches;
  } finally {
    release.resolve();
  }
  const responses = await Promise.all(requests);
  const sources = [];
  for (const response of responses) {
    assert.ok(response);
    sources.push(response.headers.get("x-sitenera-static-document"));
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected);
  }
  await Promise.all(deferred);
  assert.equal(pendingMatches, 1);
  assert.equal(matches, 1);
  assert.equal(sources.filter(source => source === "HIT").length, 1);
  assert.equal(sources.filter(source => source === "MEMORY").length, 11);
  assert.ok(reads.every(key => key.endsWith("/current")));
});

test("static revalidation uses the active artifact and consent mode without opening the edge cache", async () => {
  const { bucket, reads, values } = bucketFixture();
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address };
  let opened = 0;
  const open = async () => { opened++; return undefined; };
  const read = (headers: HeadersInit = {}, country = "US", method = "GET") => serveStaticDocument(visit(country, { headers, method }), environment, undefined, open);
  await buildStaticDocumentRelease(bucket, url, "one", current, render("one"));
  const first = await read();
  const tag = first?.headers.get("etag");
  assert.match(tag ?? "", /^W\/"[a-f0-9-]+-open-identity"$/);
  assert.match(await first?.text() ?? "", /one-US/);

  reads.length = 0;
  opened = 0;
  const condition = { "if-none-match": ', "another,tag", ' + tag!.slice(2) + ', ' };
  const unchanged = await read(condition);
  assert.equal(unchanged?.status, 304);
  assert.equal(unchanged?.body, null);
  assert.equal(unchanged?.headers.get("etag"), tag);
  assert.equal(unchanged?.headers.get("content-encoding"), null);
  assert.match(unchanged?.headers.get("cache-control") ?? "", /^private, no-cache$/);
  assert.match(unchanged?.headers.get("vary") ?? "", /accept-encoding/i);
  assert.equal(unchanged?.headers.get("set-cookie"), null);
  assert.equal(reads.length, 1);
  assert.equal(opened, 0);

  assert.equal((await read({ "if-none-match": "*" }, "US", "HEAD"))?.status, 304);
  assert.equal((await read({ ...condition, "if-match": tag! }))?.status, 412);
  assert.equal((await read({ ...condition, "if-match": "*" }))?.status, 304);
  const malformed = await read({ "if-none-match": tag + ', malformed' });
  assert.equal(malformed?.status, 200);
  await malformed?.text();
  const german = await read(condition, "DE");
  assert.equal(german?.status, 200);
  assert.notEqual(german?.headers.get("etag"), tag);
  assert.match(await german?.text() ?? "", /one-DE/);

  await buildStaticDocumentRelease(bucket, url, "two", current, render("two"));
  const fresh = await read(condition);
  const nextTag = fresh!.headers.get("etag")!;
  assert.equal(fresh?.status, 200);
  assert.notEqual(nextTag, tag);
  assert.match(await fresh?.text() ?? "", /two-US/);
  await switchStaticDocumentRelease(bucket, url, "previous");
  const rollback = await read({ "if-none-match": nextTag });
  assert.equal(rollback?.status, 200);
  assert.equal(rollback?.headers.get("etag"), tag);
  assert.match(await rollback?.text() ?? "", /one-US/);

  const pointer = [...values.entries()].find(([key]) => key.endsWith("/current"))![1];
  const legacy = JSON.parse(new TextDecoder().decode(pointer.bytes));
  delete legacy.validation;
  pointer.bytes = new TextEncoder().encode(JSON.stringify(legacy)).buffer;
  reads.length = 0;
  const legacyValidation = await read(condition);
  assert.equal(legacyValidation?.status, 304);
  assert.equal(legacyValidation?.body, null);
  assert.equal(reads.length, 2);
});

test("Workers reuse enabled visitor pointers until expiry and immediately observe local switches", async t => {
  const { bucket, reads } = bucketFixture();
  const otherIsolate = { ...bucket };
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address, CLOUDFLARE_STATIC_DOCUMENT_HEAD_TTL_MS: "1000" };
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  const serve = (headers?: HeadersInit, settings = environment) => serveStaticDocument(visit("US", { headers }), settings, undefined, async () => undefined);
  await buildStaticDocumentRelease(bucket, url, "one", current, render("one"));
  const first = await serve();
  assert.match(await first?.text() ?? "", /one-US/);
  const tag = first?.headers.get("etag") ?? "";
  reads.length = 0;
  assert.equal((await serve({ "if-none-match": tag }))?.status, 304);
  assert.equal(reads.length, 0);

  await buildStaticDocumentRelease(otherIsolate, url, "two", current, render("two"));
  assert.equal((await serve({ "if-none-match": tag }))?.status, 304);
  const bypass = await serve({ "if-none-match": tag, "cache-control": "no-cache" });
  assert.equal(bypass?.status, 200);
  assert.match(await bypass?.text() ?? "", /two-US/);
  const strict = await serve(undefined, { ...environment, CLOUDFLARE_STATIC_DOCUMENT_HEAD_TTL_MS: "6000" });
  assert.match(await strict?.text() ?? "", /two-US/);
  now += 1000;
  assert.match(await (await serve())?.text() ?? "", /two-US/);
  await buildStaticDocumentRelease(bucket, url, "three", current, render("three"));
  assert.match(await (await serve())?.text() ?? "", /three-US/);
  await switchStaticDocumentRelease(bucket, url, "previous");
  assert.match(await (await serve())?.text() ?? "", /two-US/);
  await switchStaticDocumentRelease(bucket, url, null);
  assert.equal(await serve(), undefined);
});

test("concurrent revalidations share one expired pointer lookup but explicit refreshes bypass it", async t => {
  const { bucket, reads } = bucketFixture();
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address, CLOUDFLARE_STATIC_DOCUMENT_HEAD_TTL_MS: 1000 };
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  const serve = (headers?: HeadersInit) => serveStaticDocument(visit("US", { headers }), environment, undefined, async () => undefined);
  await buildStaticDocumentRelease(bucket, url, "one", current, render("one"));
  const first = await serve();
  const tag = first?.headers.get("etag") ?? "";
  await first?.text();
  now += 1000;
  reads.length = 0;
  const responses = await Promise.all(Array.from({ length: 32 }, () => serve({ "if-none-match": tag })));
  assert.ok(responses.every(response => response?.status === 304));
  assert.equal(reads.length, 1);
  assert.equal((await serve({ "if-none-match": tag, "cache-control": "no-cache" }))?.status, 304);
  assert.equal(reads.length, 2);
});

test("without a pointer TTL, concurrent visitors share only the active lookup", async () => {
  const { bucket, reads } = bucketFixture();
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address };
  const serve = (headers?: HeadersInit) => serveStaticDocument(visit("US", { headers }), environment, undefined, async () => undefined);
  await buildStaticDocumentRelease(bucket, url, "one", current, render("one"));
  const first = await serve();
  const tag = first!.headers.get("etag")!;
  await first!.text();
  reads.length = 0;
  const validators = { "if-none-match": tag };
  const responses = await Promise.all([
    ...Array.from({ length: 32 }, () => serve(validators)),
    serve({ ...validators, "cache-control": "no-cache" }),
  ]);
  assert.ok(responses.every(response => response?.status === 304));
  assert.equal(reads.length, 2);
  assert.equal((await serve(validators))?.status, 304);
  assert.equal(reads.length, 3);
});

test("publication detaches an in-flight visitor pointer read immediately", { timeout: 5000 }, async () => {
  const { bucket } = bucketFixture();
  let pause = false;
  const opened = Promise.withResolvers<void>();
  const releaseOld = Promise.withResolvers<void>();
  const store = { ...bucket, async get(key: string) {
    const object = await bucket.get(key);
    if (pause && key.endsWith("/current")) {
      pause = false;
      opened.resolve();
      await releaseOld.promise;
    }
    return object;
  } };
  const environment = { STORAGE: store, CLOUDFLARE_STATIC_DOCUMENT_URLS: address, CLOUDFLARE_STATIC_DOCUMENT_HEAD_TTL_MS: 5000 };
  const serve = (headers?: HeadersInit) => serveStaticDocument(visit("US", { headers }), environment, undefined, async () => undefined);
  await buildStaticDocumentRelease(store, url, "one", current, render("one"));
  pause = true;
  const oldRequest = serve();
  await opened.promise;
  try {
    assert.match(await (await serve({ "cache-control": "no-cache" }))?.text() ?? "", /one-US/);
    await buildStaticDocumentRelease(store, url, "two", current, render("two"));
    assert.match(await (await serve())?.text() ?? "", /two-US/);
  } finally { releaseOld.resolve(); }
  assert.match(await (await oldRequest)?.text() ?? "", /one-US/);
  assert.match(await (await serve())?.text() ?? "", /two-US/);
});

test("private Workers Cache fallback shares only active pointer reads and checks revisions independently on refresh", { timeout: 5000 }, async () => {
  const { bucket, reads } = bucketFixture();
  const entered = Promise.withResolvers<void>();
  const unblock = Promise.withResolvers<void>();
  const deferred: Promise<unknown>[] = [];
  let stall = false;
  const store = { ...bucket, async get(key: string) {
    const object = await bucket.get(key);
    if (stall && key.endsWith("/current")) {
      stall = false;
      entered.resolve();
      await unblock.promise;
    }
    return object;
  } };
  const environment = {
    STORAGE: store, CLOUDFLARE_STATIC_DOCUMENT_URLS: address,
    CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address, CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin,
    CLOUDFLARE_STATIC_DOCUMENT_HEAD_TTL_MS: "5000",
  };
  const cache = { purge: async () => ({ success: true }) };
  const ctx = { cache, waitUntil: (promise: Promise<unknown>) => deferred.push(promise) };
  const fetch = createWorkersFetchHandler(async () => { throw new Error("Expected a static document"); });
  const privateVisit = (headers?: HeadersInit) => {
    const requestHeaders = new Headers(headers);
    requestHeaders.set("cookie", "wu_a=visitor");
    return fetch(visit("US", { headers: requestHeaders }), environment, ctx);
  };
  const publish = (marker: string) => buildStaticDocumentRelease(store, url, marker, current, render("regional"), async () => ({
    bytes: new TextEncoder().encode(`<html>${marker}</html>`), headers: '{"content-type":"text/html"}', vary: [],
  }));
  await publish("old");
  const initial = await privateVisit();
  await initial.text();
  const etag = initial.headers.get("etag")!;
  reads.length = 0;
  stall = true;
  const leader = privateVisit();
  await entered.promise;
  const followers = Array.from({ length: 11 }, () => privateVisit());
  let burstReads: number;
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    burstReads = reads.filter(key => key.endsWith("/current")).length;
    await publish("new");
    reads.length = 0;
    const refreshes = await Promise.all([
      privateVisit({ "cache-control": "no-cache" }),
      privateVisit({ "if-none-match": etag }),
      fetch(visit("US"), environment, ctx),
    ]);
    assert.equal(reads.filter(key => key.endsWith("/current")).length, 3);
    assert.ok(refreshes[2]?.headers.has("cache-tag"));
    for (const response of refreshes) assert.equal(await response.text(), "<html>new</html>");
    assert.equal(await (await privateVisit()).text(), "<html>new</html>");
  } finally {
    unblock.resolve();
  }
  for (const response of await Promise.all([leader, ...followers])) {
    assert.match(response.headers.get("cache-control") ?? "", /^private/);
    assert.equal(await response.text(), "<html>old</html>");
  }
  await Promise.all(deferred);
  assert.equal(burstReads, 1);
  reads.length = 0;
  assert.equal(await (await privateVisit()).text(), "<html>new</html>");
  assert.equal(reads.filter(key => key.endsWith("/current")).length, 1);
});

test("pending publication shares only active public pointer reads", { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { bucket, reads } = bucketFixture();
  const entered = Promise.withResolvers<void>();
  const unblock = Promise.withResolvers<void>();
  const deferred: Promise<unknown>[] = [];
  let stall = false;
  const store = { ...bucket, async get(key: string) {
    const object = await bucket.get(key);
    if (stall && key.endsWith("/current")) {
      stall = false;
      entered.resolve();
      await unblock.promise;
    }
    return object;
  } };
  const environment = {
    STORAGE: store, CLOUDFLARE_STATIC_DOCUMENT_URLS: address, CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address,
    CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin,
  };
  const ctx = { cache: { purge: async () => ({ success: true }) }, waitUntil: (promise: Promise<unknown>) => deferred.push(promise) };
  const fetch = createWorkersFetchHandler(async () => { throw new Error("Expected a static document"); });
  const serve = (headers?: HeadersInit) => fetch(visit("US", { headers }), environment, ctx);
  const renderBrowser = async () => ({ bytes: new TextEncoder().encode("<html>new</html>"), headers: '{"content-type":"text/html"}', vary: [] });
  const publish = (purge: () => Promise<void>) => buildStaticDocumentRelease(store, url, "new", current, render("regional"), renderBrowser, purge);
  await assert.rejects(publish(async () => { throw new Error("pending purge"); }), /pending purge/);
  const first = await serve();
  const etag = first.headers.get("etag")!;
  assert.equal(await first.text(), "<html>new</html>");
  reads.length = 0;
  stall = true;
  const leader = serve();
  await entered.promise;
  const followers = Array.from({ length: 11 }, () => serve());
  try {
    const [conditional, refresh] = await Promise.all([serve({ "if-none-match": etag }), serve({ "cache-control": "no-cache" })]);
    assert.equal(conditional.status, 304);
    assert.equal(await refresh.text(), "<html>new</html>");
    assert.equal(reads.filter(key => key.endsWith("/current")).length, 3);

    await publish(async () => undefined);
    reads.length = 0;
    const stable = await serve();
    assert.equal(stable.headers.get("etag"), etag);
    assert.match(stable.headers.get("cache-tag") ?? "", /^sitenera-document-/);
    assert.equal(await stable.text(), "<html>new</html>");
    assert.equal(reads.filter(key => key.endsWith("/current")).length, 1);
  } finally {
    unblock.resolve();
  }
  for (const response of await Promise.all([leader, ...followers])) {
    assert.equal(response.headers.get("cloudflare-cdn-cache-control"), "no-store");
    assert.equal(await response.text(), "<html>new</html>");
  }
  await Promise.all(deferred);
  const completedReads = reads.length;
  t.mock.timers.tick(100);
  assert.equal(reads.length, completedReads);
});

test("a slow pending publication gives the full batch one backup pointer read", { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const telemetry = t.mock.method(console, "info", () => {});
  const deferred: Promise<unknown>[] = [];
  const { bucket, reads } = bucketFixture();
  const primaryStarted = Promise.withResolvers<void>();
  const unblockPrimary = Promise.withResolvers<void>();
  let stall = false;
  const store = { ...bucket, async get(key: string) {
    const object = await bucket.get(key);
    if (stall && key.endsWith("/current")) {
      stall = false;
      primaryStarted.resolve();
      await unblockPrimary.promise;
    }
    return object;
  } };
  const environment = {
    STORAGE: store, CLOUDFLARE_STATIC_DOCUMENT_URLS: address, CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address,
    CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: url.origin, CLOUDFLARE_STATIC_PENDING_POINTER_SAMPLE_RATE: "1",
  };
  const ctx = { cache: { purge: async () => ({ success: true }) }, waitUntil: (promise: Promise<unknown>) => deferred.push(promise) };
  const fetch = createWorkersFetchHandler(async () => { throw new Error("Expected a static document"); });
  const serve = () => fetch(Object.assign(visit("US"), { cf: { country: "US", colo: "SJC" } }), environment, ctx);
  await assert.rejects(buildStaticDocumentRelease(store, url, "new", current, render("regional"), async () => ({
    bytes: new TextEncoder().encode("<html>pending</html>"), headers: '{"content-type":"text/html"}', vary: [],
  }), async () => { throw new Error("pending purge"); }), /pending purge/);
  await (await serve()).text();
  reads.length = 0;
  stall = true;
  const leader = serve();
  await primaryStarted.promise;
  try {
    t.mock.timers.tick(100);
    assert.equal(reads.filter(key => key.endsWith("/current")).length, 1);
    const followers = Array.from({ length: 11 }, () => serve());
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(1);
    for (const response of await Promise.all([leader, ...followers])) {
      assert.equal(response.headers.get("cloudflare-cdn-cache-control"), "no-store");
      assert.equal(await response.text(), "<html>pending</html>");
    }
    assert.equal(reads.filter(key => key.endsWith("/current")).length, 2);
    assert.equal(telemetry.mock.callCount(), 0);
    t.mock.timers.tick(1);
    await Promise.all(deferred);
    assert.equal(telemetry.mock.callCount(), 1);
    assert.deepEqual(telemetry.mock.calls[0]?.arguments[0], {
      event: "cms_pending_pointer_read", colo: "SJC", sampleRate: 1, pending: true, backupThresholdMs: 50,
      elapsedMs: 101, requests: 12, primaryMs: null, primaryFailed: false, backupStarted: true, winner: "backup",
    });
  } finally {
    unblockPrimary.resolve();
  }
});

test("regional edge-first HTML serves without R2 and follows tagged publication and withdrawal", async t => {
  const { bucket, reads } = bucketFixture();
  const entries = new Map<string, { bytes: ArrayBuffer; headers: Headers }>();
  const cache = {
    async match(request: RequestInfo | URL) {
      const saved = entries.get((request as Request).url);
      return saved && new Response(saved.bytes, { headers: saved.headers });
    },
    async put(request: RequestInfo | URL, value: Response) {
      entries.set((request as Request).url, { bytes: await value.arrayBuffer(), headers: new Headers(value.headers) });
    },
  };
  const zone = "a".repeat(32);
  const environment = {
    NODE_ENV: "production", STORAGE: bucket,
    CLOUDFLARE_DOCUMENT_EDGE_HOSTS: url.hostname, CLOUDFLARE_STATIC_DOCUMENT_URLS: address,
    CLOUDFLARE_STATIC_DOCUMENT_EDGE_FIRST_URLS: url.origin + "/*",
    CLOUDFLARE_CACHE_ZONE_IDS: zone, CLOUDFLARE_CACHE_PURGE_TOKEN: "test-token",
  };
  const deferred: Promise<unknown>[] = [];
  const defer = (promise: Promise<unknown>) => { deferred.push(promise); };
  const fetchPage = async (country: string, headers?: HeadersInit) => {
    const result = await serveStaticDocument(visit(country, { headers }), environment, defer, async () => cache);
    await Promise.all(deferred.splice(0));
    return result;
  };
  const purge = t.mock.method(globalThis, "fetch", async (input, init?: RequestInit) => {
    assert.equal(input, `https://api.cloudflare.com/client/v4/zones/${zone}/purge_cache`);
    const { tags } = JSON.parse(String(init?.body));
    assert.match(tags[0], /^sitenera-document-[a-f0-9]{64}$/);
    for (const [key, value] of entries) {
      if (tags.includes(value.headers.get("cache-tag"))) entries.delete(key);
    }
    return Response.json({ success: true });
  });
  const manage = workersPublication(environment).manageStaticDocument!;
  await buildStaticDocumentRelease(bucket, url, "one", current, renderCompressible("one"));
  reads.length = 0;
  const cold = await fetchPage("US");
  assert.equal(cold?.headers.get("x-sitenera-static-document"), "MISS");
  assert.match(await cold?.text() ?? "", /one-US/);
  assert.equal(reads.length, 2);
  reads.length = 0;
  const warm = await fetchPage("US");
  assert.equal(warm?.headers.get("x-sitenera-static-edge-cache"), "HIT");
  assert.equal(warm?.headers.get("x-sitenera-static-edge-etag"), null);
  assert.match(await warm?.text() ?? "", /one-US/);
  assert.equal(reads.length, 0);
  assert.match(await (await fetchPage("DE"))?.text() ?? "", /one-DE/);
  const zipped = await fetchPage("US", { "accept-encoding": "gzip" });
  assert.match(gunzipSync(Buffer.from(await zipped!.arrayBuffer())).toString(), /one-US/);
  const etag = warm?.headers.get("etag") ?? "";
  assert.equal((await fetchPage("US", { "if-none-match": etag }))?.status, 304);
  assert.equal((await fetchPage("US", { "cache-control": "no-cache" }))?.headers.get("x-sitenera-static-edge-cache"), null);

  const { staticDocumentEdgeFirstPurge } = await import("@sitenera/service/static-document-release.ts");
  assert.ok(staticDocumentEdgeFirstPurge({ ...environment, CLOUDFLARE_STATIC_DOCUMENT_EDGE_FIRST_URLS: address }, url));
  assert.equal(staticDocumentEdgeFirstPurge(environment, new URL(url.pathname, "https://other.example")), undefined);
  assert.equal(staticDocumentEdgeFirstPurge({ ...environment, CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address }, url), undefined);
  await buildStaticDocumentRelease(bucket, url, "two", current, renderCompressible("two"), undefined,
    staticDocumentEdgeFirstPurge(environment, url));
  const revalidate = await fetchPage("US", { "if-none-match": etag });
  assert.equal(revalidate?.status, 200);
  assert.match(await revalidate?.text() ?? "", /two-US/);
  assert.match(await (await fetchPage("US"))?.text() ?? "", /two-US/);
  assert.equal((await fetchPage("US"))?.headers.get("x-sitenera-static-edge-cache"), "HIT");
  const release = (await staticDocumentReleaseStatus(bucket, url))!;
  const disabled = (await manage(url, { operation: "disable", expectedRevision: release.revision }))!;
  assert.equal(await fetchPage("US"), undefined);
  const worker = createWorkersFetchHandler(async () => new Response("dynamic"));
  assert.equal(await (await worker(visit("US"), environment, { waitUntil: defer })).text(), "dynamic");
  await manage(url, { operation: "restore", expectedRevision: disabled.revision });
  assert.match(await (await fetchPage("US"))?.text() ?? "", /two-US/);
  assert.equal(purge.mock.callCount(), 3);
});

test("Worker HTML memory hits stay scoped to release, consent, and encoding", async t => {
  const { bucket, reads } = bucketFixture();
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address, CLOUDFLARE_STATIC_DOCUMENT_HEAD_TTL_MS: 5000,
    CLOUDFLARE_STATIC_DOCUMENT_BODY_TTL_MS: "2000" };
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  let edgeOpens = 0;
  const edge = async () => { edgeOpens++; return undefined; };
  const fetch = (country = "US", headers?: HeadersInit, method = "GET") =>
    serveStaticDocument(visit(country, { method, headers }), environment, undefined, edge);
  const renderSized = async (country: string) => {
    const response = await render("one")(country);
    return new Response((await response.text()).replace("</html>", " ".repeat(270_000) + "</html>"), { headers: response.headers });
  };
  await buildStaticDocumentRelease(bucket, url, "one", current, renderSized);
  const first = await fetch();
  assert.match(await first?.text() ?? "", /one-US/);
  assert.equal(edgeOpens, 1);
  reads.length = 0;
  assert.equal(first?.headers.get("set-cookie"), null);
  const repeated = await fetch("US", { cookie: "wu_a=visitor" });
  assert.equal(repeated?.headers.get("x-sitenera-static-document"), "MEMORY");
  assert.equal(repeated?.headers.get("set-cookie"), null);
  assert.equal(repeated?.headers.get("x-sitenera-static-visitor"), null);
  assert.equal(repeated?.headers.get("x-sitenera-static-artifact-size"), null);
  assert.equal(repeated?.headers.get("etag"), first?.headers.get("etag"));
  assert.match(await repeated?.text() ?? "", /one-US/);
  assert.equal(reads.length, 0);
  assert.equal(edgeOpens, 1);
  assert.equal((await fetch("US", undefined, "HEAD"))?.body, null);
  assert.equal((await fetch("US", { "if-none-match": first?.headers.get("etag") ?? "" }))?.status, 304);
  assert.equal(edgeOpens, 1);

  assert.match(await (await fetch("DE"))?.text() ?? "", /one-DE/);
  for (const source of ["MISS", "MEMORY"]) {
    const encoded = await fetch("US", { "accept-encoding": "gzip" });
    assert.equal(encoded?.headers.get("x-sitenera-static-document"), source);
    assert.equal(encoded?.headers.get("content-encoding"), "gzip");
    assert.match(gunzipSync(Buffer.from(await encoded!.arrayBuffer())).toString(), /one-US/);
  }
  now += 2000;
  const expired = await fetch();
  assert.equal(expired?.headers.get("x-sitenera-static-document"), "MISS");
  assert.match(await expired?.text() ?? "", /one-US/);
  await buildStaticDocumentRelease(bucket, url, "two", current, render("two"));
  const published = await fetch();
  assert.equal(published?.headers.get("x-sitenera-static-document"), "MISS");
  assert.match(await published?.text() ?? "", /two-US/);
  await switchStaticDocumentRelease(bucket, url, "previous");
  assert.match(await (await fetch())?.text() ?? "", /one-US/);
  assert.equal((await fetch("US", { "cache-control": "no-cache" }))?.headers.get("x-sitenera-static-document"), "MISS");
});

test("a known oversized edge HIT does not clone HTML for the memory cache", async () => {
  const { bucket } = bucketFixture();
  const html = `<html>${" ".repeat(400_000)}</html>`;
  await buildStaticDocumentRelease(bucket, url, "oversize", current, render("oversize"), async () => ({
    bytes: new TextEncoder().encode(html), headers: JSON.stringify({ "content-type": "text/html" }), vary: [],
  }));
  let cached: { body: ArrayBuffer; headers: Headers } | undefined;
  let clones = 0;
  const open = async () => ({
    async put(_request: RequestInfo | URL, response: Response) {
      cached = { body: await response.arrayBuffer(), headers: response.headers };
    },
    async match() {
      if (!cached) return;
      const response = new Response(cached.body, { headers: cached.headers });
      const clone = response.clone.bind(response);
      response.clone = () => { clones++; return clone(); };
      return response;
    },
  });
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address,
    CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: address, CLOUDFLARE_STATIC_DOCUMENT_BODY_TTL_MS: 30_000 };
  const serve = () => serveStaticDocument(visit("US"), environment, undefined, open);
  assert.equal(await (await serve())?.text(), html);
  const hit = await serve();
  assert.equal(hit?.headers.get("x-sitenera-static-document"), "HIT");
  assert.equal(hit?.headers.get("x-sitenera-static-artifact-size"), null);
  assert.equal(await hit?.text(), html);
  assert.equal(clones, 0);
});

test("large eligible pages evict the oldest body within the Worker memory budget", async () => {
  const { bucket } = bucketFixture();
  const html = `<html>${" ".repeat(370_000)}</html>`;
  const addresses = Array.from({ length: 12 }, (_, index) => new URL(`/page-${index}`, url));
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: addresses.join(","),
    CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: addresses.join(","), CLOUDFLARE_STATIC_DOCUMENT_BODY_TTL_MS: 30_000 };
  const serve = (address: URL) => serveStaticDocument(new Request(address), environment, undefined, async () => undefined);
  for (const address of addresses) {
    await buildStaticDocumentRelease(bucket, address, "large", current, render("large"), async () => ({
      bytes: new TextEncoder().encode(html), headers: JSON.stringify({ "content-type": "text/html" }), vary: [],
    }));
    assert.equal(await (await serve(address))?.text(), html);
  }
  const recent = await serve(addresses[1]!);
  assert.equal(recent?.headers.get("x-sitenera-static-document"), "MEMORY");
  await recent?.text();
  const oldest = await serve(addresses[0]!);
  assert.equal(oldest?.headers.get("x-sitenera-static-document"), "MISS");
  await oldest?.text();
});

test("versions isolate late edge fills, failures and rollback", async () => {
  const { bucket, reads, values } = bucketFixture();
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address };
  const cached = new Map<string, { response: Response; expiresAt: number }>();
  let nowSeconds = 0;
  let releasePut!: () => void;
  const putGate = new Promise<void>(resolve => { releasePut = resolve; });
  let blocked = true;
  const open = async () => ({
    async put(key: RequestInfo | URL, response: Response) {
      if (blocked) {
        blocked = false;
        await putGate;
      }
      const maxAge = Number(/\bmax-age=(\d+)/.exec(response.headers.get("cache-control") ?? "")?.[1]);
      cached.set((key as Request).url, { response: response.clone(), expiresAt: nowSeconds + maxAge });
    },
    async match(key: RequestInfo | URL) {
      const entry = cached.get((key as Request).url);
      return entry && entry.expiresAt > nowSeconds ? entry.response.clone() : undefined;
    },
  });
  const serve = () => serveStaticDocument(visit("US"), environment, undefined, open);
  const first = await buildStaticDocumentRelease(bucket, url, "one", current, render("one"));
  assert.ok(first);
  const blockedResponse = serveStaticDocument(visit("US"), environment, () => {}, open);
  assert.match(await (await blockedResponse)?.text() ?? "", /one-US/);
  await assert.rejects(buildStaticDocumentRelease(bucket, url, "partial", current, async country =>
    country === "DE" ? new Response(null, { status: 503 }) : render("partial")(country)), /complete public-cache/);
  let versionChecks = 0;
  const obsolete = await buildStaticDocumentRelease(bucket, url, "obsolete", async () => ++versionChecks < 5, render("obsolete"));
  assert.equal(obsolete, undefined);
  assert.equal((await staticDocumentReleaseStatus(bucket, url))?.artifact, first);
  const second = await buildStaticDocumentRelease(bucket, url, "two", current, render("two"));
  assert.ok(second);
  releasePut();
  assert.match(await (await serve())?.text() ?? "", /two-US/);
  nowSeconds += 600;
  reads.length = 0;
  const hit = await serve();
  assert.equal(hit?.headers.get("x-sitenera-static-document"), "HIT");
  assert.equal(hit?.headers.get("cache-control"), "private, no-cache");
  assert.equal(reads.length, 1);
  await hit?.text();
  await switchStaticDocumentRelease(bucket, url, "previous");
  assert.match(await (await serve())?.text() ?? "", /one-US/);
  await switchStaticDocumentRelease(bucket, url, null);
  assert.equal(await serve(), undefined);
  assert.equal(await buildStaticDocumentRelease(bucket, url, "three", current, render("three")), undefined);
  await switchStaticDocumentRelease(bucket, url, second);
  const missing = [...values.keys()].find(key => key.endsWith(second + "/open.html"))!;
  await bucket.delete(missing);
  assert.equal((await serve())?.status, 503);
});

test("large releases negotiate precompressed HTML independently of cached identity and retain it after rollback", async () => {
  const { bucket, reads, values } = bucketFixture();
  const environment = { STORAGE: bucket, CLOUDFLARE_STATIC_DOCUMENT_URLS: address };
  const cached = new Map<string, { headers: Headers; body: ArrayBuffer }>();
  const open = async () => ({
    async put(key: RequestInfo | URL, response: Response) {
      cached.set((key as Request).url, { headers: response.headers, body: await response.arrayBuffer() });
    },
    async match(key: RequestInfo | URL) {
      const record = cached.get((key as Request).url);
      return record && new Response(record.body, { headers: record.headers });
    },
  });
  const html = '<html data-analytics-enabled="1"><p>' + "日本語の公開ページ".repeat(4096) + '</p></html>';
  const materialize = async () => new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "x-sitenera-edge-cache": "HIT" } });
  const call = (encoding: string, method = "GET", clientAcceptEncoding?: string, validator?: string) => {
    const request = visit("US", { method, headers: { "accept-encoding": encoding, ...(validator ? { "if-none-match": validator } : {}) } });
    if (clientAcceptEncoding !== undefined) Object.assign(request, { cf: { country: "US", clientAcceptEncoding } });
    return serveStaticDocument(request, environment, undefined, open);
  };
  await buildStaticDocumentRelease(bucket, url, "compressed", current, materialize);
  const first = await call("gzip");
  assert.equal(first?.headers.get("content-encoding"), "gzip");
  assert.equal(first?.headers.get("set-cookie"), null);
  assert.equal(gunzipSync(Buffer.from(await first!.arrayBuffer())).toString(), html);
  const raw = await call("br, gzip", "GET", "gzip;q=0, identity;q=1");
  assert.equal(raw?.headers.get("content-encoding"), null);
  assert.equal(raw?.headers.get("x-sitenera-static-document"), "MISS");
  assert.match(raw?.headers.get("vary") ?? "", /accept-encoding/i);
  assert.equal(await raw?.text(), html);
  assert.notEqual(raw?.headers.get("etag"), first?.headers.get("etag"));
  const brotli = await call("gzip, br");
  assert.equal(brotli?.headers.get("content-encoding"), "br");
  assert.notEqual(brotli?.headers.get("etag"), first?.headers.get("etag"));
  assert.equal(brotliDecompressSync(Buffer.from(await brotli!.arrayBuffer())).toString(), html);
  const brotliNotModified = await call("br", "GET", undefined, brotli!.headers.get("etag")!);
  assert.equal(brotliNotModified?.status, 304);
  assert.equal(brotliNotModified?.body, null);
  const weighted = await call("br;q=0.3, gzip;q=1");
  assert.equal(weighted?.headers.get("content-encoding"), "gzip");
  await weighted?.arrayBuffer();
  reads.length = 0;
  const gzipHit = await call("gzip");
  assert.equal(gzipHit?.headers.get("content-encoding"), "gzip");
  assert.equal(gzipHit?.headers.get("x-sitenera-static-document"), "HIT");
  assert.equal(reads.length, 1);
  await gzipHit?.arrayBuffer();
  const head = await call("gzip", "HEAD");
  assert.equal(head?.headers.get("content-encoding"), "gzip");
  assert.equal(head?.body, null);
  assert.equal((await call("gzip;q=0, identity;q=0"))?.status, 406);
  const active = await staticDocumentReleaseStatus(bucket, url);
  const failingBucket: R2Bucket = {
    ...bucket,
    async put(key, bytes, options) {
      return key.endsWith(".gz") ? null : bucket.put(key, bytes, options);
    },
  };
  await assert.rejects(buildStaticDocumentRelease(failingBucket, url, "partial-gzip", current, materialize), /gzip artifact write was refused/);
  assert.equal((await staticDocumentReleaseStatus(bucket, url))?.revision, active?.revision);
  await buildStaticDocumentRelease(bucket, url, "small", current, render("small"));
  const identity = await call("gzip");
  assert.equal(identity?.headers.get("content-encoding"), null);
  assert.match(await identity?.text() ?? "", /small/);
  await switchStaticDocumentRelease(bucket, url, "previous");
  const rolledBack = await call("gzip");
  assert.equal(rolledBack?.headers.get("content-encoding"), "gzip");
  assert.equal(gunzipSync(Buffer.from(await rolledBack!.arrayBuffer())).toString(), html);
  const restoredBrotli = await call("br");
  assert.equal(restoredBrotli?.headers.get("content-encoding"), "br");
  assert.equal(brotliDecompressSync(Buffer.from(await restoredBrotli!.arrayBuffer())).toString(), html);
  const pointer = [...values].find(([key]) => key.endsWith("/current"))![1];
  const release = JSON.parse(new TextDecoder().decode(pointer.bytes));
  delete release.br;
  pointer.bytes = new TextEncoder().encode(JSON.stringify(release)).buffer;
  const legacy = await call("br, gzip");
  assert.equal(legacy?.headers.get("content-encoding"), "gzip");
  await legacy?.arrayBuffer();
});
