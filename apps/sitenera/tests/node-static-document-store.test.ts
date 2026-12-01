import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { brotliDecompressSync } from "node:zlib";
import { openNodeStaticDocumentStore } from "@sitenera/service/node-static-document-store.ts";
import { nodeStaticDocumentTarget, nodeStaticDocumentWarmer, publishNodeStaticDocument, registerNodeStaticDocumentRenderer, registerNodeStaticDocumentStore } from "@sitenera/service/node-static-document-runtime.ts";
import { buildStaticDocumentRelease, serveDocumentRelease, staticDocumentReleaseStatus, switchStaticDocumentRelease } from "@sitenera/service/static-document-release.ts";
import { readPublicDocumentCapture } from "@platform/theme/document-capture.ts";

test("file snapshots are shared, immutable and switched atomically across Node readers", async t => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-static-files-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const publisher = openNodeStaticDocumentStore(directory)!;
  const secondPublisher = openNodeStaticDocumentStore(directory)!;
  const replica = openNodeStaticDocumentStore(directory)!;
  const url = new URL("https://test.example/ja-jp");
  const render = (edition: string) => async (country: string) => new Response(`<html>${edition}-${country}</html>`, {
    headers: { "content-type": "text/html", "x-sitenera-edge-cache": "HIT" },
  });
  const serve = () => serveDocumentRelease(new Request(url), url, replica, async () => "opt-in");
  assert.equal(await serve(), undefined);
  const first = await buildStaticDocumentRelease(publisher, url, "original", async () => true, render("old"));
  assert.ok(first);
  const original = await serve();
  assert.equal(original?.headers.get("x-sitenera-static-document"), "FILE");
  assert.match(await original?.text() ?? "", /old-DE/);
  const releases = await Promise.all([
    buildStaticDocumentRelease(publisher, url, "change", async () => true, render("new")),
    buildStaticDocumentRelease(secondPublisher, url, "change", async () => true, render("new")),
  ]);
  assert.equal(releases.filter(Boolean).length, 1);
  assert.equal((await staticDocumentReleaseStatus(replica, url))?.previous, first);
  assert.match(await (await serve())?.text() ?? "", /new-DE/);
  await switchStaticDocumentRelease(secondPublisher, url, "previous");
  assert.match(await (await serve())?.text() ?? "", /old-DE/);
  await switchStaticDocumentRelease(publisher, url, null);
  assert.equal(await serve(), undefined);
  await switchStaticDocumentRelease(secondPublisher, url, "resume");
  assert.match(await (await serve())?.text() ?? "", /old-DE/);
  const shared = "<html>" + "common-shared".repeat(4096) + "</html>";
  await buildStaticDocumentRelease(publisher, url, "shared", async () => true, async () => new Response(shared, {
    headers: { "content-type": "text/html", "x-sitenera-edge-cache": "HIT" },
  }));
  assert.equal((await staticDocumentReleaseStatus(replica, url))?.shared, true);
  assert.match(await (await serve())?.text() ?? "", /common-shared/);
  await switchStaticDocumentRelease(secondPublisher, url, "previous");
  assert.match(await (await serve())?.text() ?? "", /old-DE/);
  await switchStaticDocumentRelease(secondPublisher, url, "previous");
  assert.match(await (await serve())?.text() ?? "", /common-shared/);
  const brotli = await serveDocumentRelease(new Request(url, { headers: { "accept-encoding": "br" } }), url, replica, async () => "opt-in");
  assert.equal(brotli?.headers.get("content-encoding"), "br");
  assert.equal(brotliDecompressSync(Buffer.from(await brotli!.arrayBuffer())).toString(), shared);
});

test("the Node publisher supports an automatic origin and skips dynamic warming until static delivery is disabled", async t => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-static-warm-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const url = new URL("https://test.example/ja-jp");
  const store = openNodeStaticDocumentStore(directory)!;
  const environment = {
    CMS_STATIC_DOCUMENT_DIR: directory, CMS_STATIC_DOCUMENT_URLS: url.origin + "/*", CMS_STATIC_BROWSER_CONSENT_URLS: url.href,
  };
  const rendered: string[] = [];
  const rendererCapture = await import(new URL("../../../packages/platform/theme/document-capture.ts?renderer", import.meta.url).href);
  assert.notEqual(rendererCapture.readPublicDocumentCapture, readPublicDocumentCapture);
  registerNodeStaticDocumentStore(openNodeStaticDocumentStore);
  registerNodeStaticDocumentRenderer(async request => {
    const capture = rendererCapture.readPublicDocumentCapture(request);
    const { country } = (request as Request & { cf: { country: string } }).cf;
    rendered.push((capture?.browserConsent ? "shared" : "dynamic") + ":" + country);
    if (!capture?.browserConsent) return new Response(null, { status: 204 });
    capture.ready = true;
    return new Response("<html>Published</html>", { headers: { "content-type": "text/html" } });
  });
  assert.equal(await nodeStaticDocumentWarmer(environment, new URL("https://other.example/fr")), undefined);
  assert.deepEqual(await nodeStaticDocumentWarmer(environment, url), []);
  await publishNodeStaticDocument(environment, url, "one", async () => true, new AbortController().signal);
  assert.deepEqual(await nodeStaticDocumentWarmer(environment, url), []);
  const published = await serveDocumentRelease(new Request(url), url, store, async () => undefined, undefined, true);
  assert.equal(await published?.text(), "<html>Published</html>");
  assert.deepEqual(rendered, ["shared:DE"]);

  const campaign = new Request(url.href + "?utm_source=email&gclid=example");
  const campaignEnvironment = { ...environment, CMS_STATIC_DOCUMENT_CAMPAIGN_URLS: "true" };
  assert.equal(nodeStaticDocumentTarget(campaign, environment), undefined);
  const target = nodeStaticDocumentTarget(campaign, campaignEnvironment);
  assert.deepEqual(target, { url, browserConsent: true });
  const campaignDocument = await serveDocumentRelease(campaign, target!.url, store, async () => undefined, undefined, target!.browserConsent);
  assert.equal(await campaignDocument?.text(), "<html>Published</html>");
  assert.equal(campaignDocument?.headers.get("etag"), published?.headers.get("etag"));
  assert.equal(campaignDocument?.headers.get("location"), null);
  assert.equal(campaignDocument?.headers.get("cache-control"), "private, no-cache");
  assert.match(campaign.url, /\?utm_source=email&gclid=example$/);
  for (const extra of ["page=2", "ticket=preview", "filter=product"]) {
    assert.equal(nodeStaticDocumentTarget(new Request(campaign.url + "&" + extra), campaignEnvironment), undefined);
  }

  await switchStaticDocumentRelease(store, url, null);
  const regional = await nodeStaticDocumentWarmer(environment, url);
  assert.equal(regional?.length, 3);
  for (const warm of regional ?? []) assert.equal((await warm(url)).status, 204);
  assert.deepEqual(rendered, ["shared:DE", "dynamic:US", "dynamic:DE", "dynamic:CH"]);
});
