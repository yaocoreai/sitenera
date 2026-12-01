import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { Cache } from "@platform/cache/contracts.ts";
import { documentGenerationKey, entryDocumentGenerationKey, htmlDocumentGenerationKey, htmlDocumentPathGenerationKey, localeRoutingCacheGenerationKey, pageDocumentPathGenerationKey, translationLocaleGenerationKey, warmDocumentCacheHeader } from "@platform/http/cache-control.ts";
import type { EnqueueJobInput, EnqueueReceipt, Queue } from "@service/common/queue/model/contracts.ts";
import type { AppContext } from "@service/common/app/context.ts";
import { handlers } from "@service/features/cms/background.ts";
import { archiveHomepagePayloadJob, enqueueHomepagePayloadArchive, enqueuePageHtmlWarm, enqueueSiteHtmlPublication, flushPageHtmlPublicationJob, flushSiteHtmlPublicationJob, runHomepagePayloadArchive, runPageHtmlWarm, warmPageHtmlJob } from "@service/features/cms/page/html-warm.ts";
import { requestPageHtmlPublication } from "@service/features/cms/page/publication.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import "@sitenera/service/workers-publication.ts";
import { testDouble } from "./test-double.ts";

test("only the production Workers service context enables homepage archives and local variants", async () => {
  const context = { environment: { SERVICE_ORIGINS: "https://site.example" } };
  assert.equal(createServiceAppContext({ ...context, deployment: "workers", mode: "production" }).configuration.archiveHomepageSnapshots, true);
  assert.equal(createServiceAppContext({ ...context, deployment: "workers", mode: "development" }).configuration.archiveHomepageSnapshots, undefined);
  assert.equal(createServiceAppContext({ ...context, deployment: "standalone", mode: "production" }).configuration.archiveHomepageSnapshots, undefined);
  const environment = { ...context.environment, NODE_ENV: "production", CLOUDFLARE_DOCUMENT_EDGE_HOSTS: "site.example" };
  const config = createServiceAppContext({ environment, deployment: "workers", mode: "production" }).configuration;
  assert.equal((await config.homepageWarmRequests?.(new URL("https://site.example")))?.length, 3);
  assert.equal(await config.homepageWarmRequests?.(new URL("https://other.example")), undefined);
});

test("only the active collection generation queues and publishes its pagination", async () => {
  const origin = "https://site.example";
  const target = { url: origin + "/fr/catalog", locale: "fr" };
  const submitted: EnqueueJobInput<unknown>[] = [];
  const rendered: (number | undefined)[] = [];
  let generation = "first";
  const capabilities: Record<string, unknown> = {
    cache: testDouble<Cache>({ async getMany(keys) { return keys.map(() => generation); } }),
    queue: testDouble<Queue>({ enqueueBatch: undefined, async enqueue(input) { submitted.push(input); return {} as EnqueueReceipt; } }),
    serviceConfiguration: { allowedOrigins: [origin], staticDocumentUrls: [target.url],
      pageWarmRequests: async () => [],
      async publishWarmedDocument(_url: URL, _version: string, _current: () => Promise<boolean>, _signal: AbortSignal, _translation?: string, page?: number) {
        rendered.push(page);
        if (page === undefined) return 3;
      },
    },
  };
  const handler = await handlers.get("job:" + flushPageHtmlPublicationJob.key)!.create({ get: key => capabilities[key] });
  const context = { signal: new AbortController().signal };
  await handler(target, context);
  const second = submitted[0]!.payload as Parameters<typeof runPageHtmlWarm>[1];
  assert.deepEqual(second.pagination, { page: 2, last: 3 });
  await handler(second, context);
  const third = submitted[1]!.payload as Parameters<typeof runPageHtmlWarm>[1];
  assert.equal(third.version, second.version);
  assert.deepEqual(third.pagination, { page: 3, last: 3 });
  generation = "next";
  await handler(third, context);
  assert.deepEqual(rendered, [undefined, 2]);
  assert.equal((submitted[2]!.payload as Parameters<typeof runPageHtmlWarm>[1]).pagination, undefined);
});

test("production Workers hand configured content pages directly to the static publisher", async () => {
  const chapter = "https://site.example/ja-jp/catalog";
  const outsideHost = "https://other.example/ja-jp/catalog";
  let disabled = false;
  const storage = {
    async get(key: string) {
      if (!disabled) return null;
      const body = Response.json({ revision: crypto.randomUUID(), artifact: null, disabled: true }).body;
      return { key, body, etag: "disabled" };
    },
    async put() { return null; },
    async delete() {},
    async list() { return { objects: [], truncated: false }; },
  };
  const { configuration } = createServiceAppContext({
    deployment: "workers", mode: "production", environment: {
      NODE_ENV: "production", SERVICE_ORIGINS: "https://site.example,https://other.example",
      CLOUDFLARE_DOCUMENT_EDGE_HOSTS: "site.example", CLOUDFLARE_STATIC_DOCUMENT_URLS: `${chapter},${outsideHost}`,
      STORAGE: storage,
    },
  });
  assert.deepEqual(await configuration.pageWarmRequests?.(new URL(chapter)), []);
  assert.equal(typeof configuration.publishWarmedDocument, "function");
  assert.deepEqual(configuration.staticDocumentUrls, [chapter]);
  assert.equal(await configuration.pageWarmRequests?.(new URL(outsideHost)), undefined);
  assert.equal(await configuration.pageWarmRequests?.(new URL("https://site.example/ja-jp/other")), undefined);
  disabled = true;
  assert.equal((await configuration.pageWarmRequests?.(new URL(chapter)))?.length, 3);
});

test("HTML warm jobs deduplicate a publication, skip superseded work, and verify anonymous cache hits", async () => {
  const origin = "https://site.example";
  const target = { url: `${origin}/ja-jp`, locale: "ja-jp" };
  const submitted: EnqueueJobInput<unknown>[] = [];
  let generation = "first";
  const key = pageDocumentPathGenerationKey("site.example", "/ja-jp");
  const cache = testDouble<Cache>({ async getMany(keys) { return keys.map(item => item === key ? generation : null); } });
  const queue = testDouble<Queue>({ enqueueBatch: undefined, async enqueue(input) { submitted.push(input); return {} as EnqueueReceipt; } });
  const enqueue = () => enqueuePageHtmlWarm(cache, async () => queue, [target, {
    url: "https://other.example/ja-jp", locale: "ja-jp",
  }, { url: `${target.url}?ticket=private`, locale: "ja-jp" }], [origin]);
  await enqueue();
  await enqueue();
  assert.equal(submitted.length, 2);
  assert.equal(submitted[0]!.job, warmPageHtmlJob);
  assert.equal(submitted[0]!.idempotencyKey, submitted[1]!.idempotencyKey);
  generation = "second";
  await enqueue();
  assert.notEqual(submitted[1]!.idempotencyKey, submitted[2]!.idempotencyKey);
  const work = (index: number) => submitted[index]!.payload as Parameters<typeof runPageHtmlWarm>[1];
  const signal = new AbortController().signal;
  let visits = 0;
  const request: typeof fetch = async (input, init) => {
    assert.equal(String(input), target.url);
    assert.equal(init?.redirect, "manual");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get(warmDocumentCacheHeader), visits ? "probe" : "1");
    assert.equal(headers.has("cookie"), false);
    assert.equal(headers.has("authorization"), false);
    return ++visits === 1
      ? new Response("<html></html>", { headers: { "content-type": "text/html" } })
      : new Response(null, { status: 204, headers: { [warmDocumentCacheHeader]: "hit" } });
  };
  assert.equal(await runPageHtmlWarm(cache, work(0), [origin], signal, request), "superseded");
  assert.equal(visits, 0);
  const capabilities: Record<string, unknown> = {
    cache, queue, serviceConfiguration: { allowedOrigins: [origin], staticDocumentUrls: [target.url] },
  };
  const buildHandler = await handlers.get("job:" + warmPageHtmlJob.key)!.create({
    get: name => capabilities[name],
  });
  await buildHandler(work(0), { signal });
  assert.deepEqual(submitted.at(-1)?.payload, work(2));
  await runPageHtmlWarm(cache, work(2), [origin], signal, request);
  assert.equal(visits, 2);
  await assert.rejects(runPageHtmlWarm(cache, work(2), [origin], signal, async () =>
    new Response("<html></html>", { headers: { "content-type": "text/html" } })), /not available in the document cache/);

  const variantVisits: string[] = [];
  const variants = async () => ["US", "DE", "CH"].map(country => async (_input: RequestInfo | URL, init?: RequestInit) => {
    const phase = new Headers(init?.headers).get(warmDocumentCacheHeader);
    variantVisits.push(country + ":" + phase);
    return phase === "probe" ? new Response(null, { status: 204, headers: { [warmDocumentCacheHeader]: "hit" } }) :
      new Response("<html></html>", { headers: { "content-type": "text/html" } });
  });
  await runPageHtmlWarm(cache, work(2), [origin], signal, undefined, variants);
  assert.deepEqual(variantVisits, ["US:1", "US:probe", "DE:1", "DE:probe", "CH:1", "CH:probe"]);
  variantVisits.length = 0;
  let publications = 0;
  await runPageHtmlWarm(cache, work(2), [origin], signal, async () => {
    throw new Error("A static publisher handles its own rendering");
  }, variants, async (url, version, current) => {
    assert.equal(url.href, target.url);
    assert.equal(version, work(2).version);
    assert.equal(await current(), true);
    publications++;
  }, async () => []);
  assert.equal(publications, 1);
  assert.deepEqual(variantVisits, []);
  await runPageHtmlWarm(cache, work(2), [origin], signal, undefined, async () => {
    const singles = await variants();
    return [async (input, init) => {
      generation = "third";
      return singles[0]!(input, init);
    }, ...singles.slice(1)];
  });
  assert.deepEqual(variantVisits, ["US:1"]);
});

test("batch HTML warm scheduling reads duplicate versions once and versions the collection publication identity", async () => {
  const origin = "https://site.example";
  const targets = Array.from({ length: 30 }, (_, index) => ({ url: origin + `/ja-jp/page-${index}`, locale: "ja-jp" }));
  const values = new Map<string, string>([[documentGenerationKey, "documents"], [translationLocaleGenerationKey("ja-jp"), "translation"]]);
  targets.forEach(({ url }, index) => values.set(pageDocumentPathGenerationKey("site.example", new URL(url).pathname)!, String(index)));
  const reads: (readonly string[])[] = [];
  const submitted: EnqueueJobInput<unknown>[] = [];
  const cache = testDouble<Cache>({ async getMany(keys) { reads.push(keys); return keys.map(key => values.get(key) ?? null); } });
  const queue = testDouble<Queue>({ async enqueueBatch(inputs) { submitted.push(...inputs); return []; } });
  await enqueuePageHtmlWarm(cache, async () => queue, [{ url: "https://other.example/ja-jp", locale: "ja-jp" }, ...targets], [origin]);
  assert.equal(reads.length, 2);
  for (const keys of reads) {
    assert.equal(keys.length, new Set(keys).size);
    assert.equal(keys.filter(key => key === documentGenerationKey).length, 1);
    assert.equal(keys.filter(key => key === translationLocaleGenerationKey("ja-jp")).length, 1);
  }
  const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  for (const [index, target] of targets.entries()) {
    const path = new URL(target.url).pathname;
    const keys = [documentGenerationKey, entryDocumentGenerationKey, htmlDocumentGenerationKey, localeRoutingCacheGenerationKey,
      pageDocumentPathGenerationKey("site.example", path)!, htmlDocumentPathGenerationKey("site.example", path)!, translationLocaleGenerationKey(target.locale)];
    const work = { ...target, version: hash(keys.map(key => values.get(key) ?? null)) };
    assert.deepEqual(submitted[index]?.payload, work);
    assert.equal(submitted[index]?.idempotencyKey, hash([hash(work), "pagination-v1"]));
  }
});

test("static page saves coalesce within five seconds while site saves retain ten-second windows", async t => {
  const start = 1_800_000_000_000;
  let now = start;
  t.mock.method(Date, "now", () => now);
  const origin = "https://site.example";
  const target = { url: origin + "/ja-jp", locale: "ja-jp" };
  const pathKey = pageDocumentPathGenerationKey("site.example", "/ja-jp");
  let generation = "previous";
  const cache = testDouble<Cache>({ async getMany(keys) { return keys.map(key => key === pathKey ? generation : null); } });
  const jobs = new Map<string, EnqueueJobInput<unknown>>();
  const published: string[] = [];
  const queue = testDouble<Queue>({
    enqueueBatch: undefined,
    async enqueue(input) {
      const key = input.idempotencyKey!;
      assert.ok(key);
      if (jobs.has(key)) assert.equal(input.runAt, jobs.get(key)?.runAt);
      else jobs.set(key, input);
      return {} as EnqueueReceipt;
    },
  });
  const app = testDouble<AppContext>({
    platform: { deployment: "workers", mode: "production", appName: "test", environment: {} },
    configuration: {
      allowedOrigins: [origin], staticDocumentUrls: [target.url],
      async pageWarmRequests() { return []; },
      async publishWarmedDocument(url, version, current) {
        assert.equal(url.href, target.url);
        assert.equal(version, createHash("sha256").update(JSON.stringify([null, null, null, null, generation, null, null])).digest("hex"));
        assert.equal(await current(), true);
        published.push(version);
      },
    },
    async jobPublisher() { return queue; },
  });
  for (let edit = 0; edit < 20; edit++) {
    now = start + edit * 250;
    generation = String(edit);
    await requestPageHtmlPublication(app, cache, [target]);
  }
  const first = [...jobs.values()];
  assert.equal(first.length, 1);
  assert.equal(first[0]!.job.key, flushPageHtmlPublicationJob.key);
  assert.deepEqual(first[0]!.payload, target);
  assert.equal(first[0]!.runAt, new Date(start + 5_000).toISOString());
  await enqueueSiteHtmlPublication(queue);
  const site = [...jobs.values()].find(job => job.job.key === flushSiteHtmlPublicationJob.key);
  assert.equal(site?.runAt, new Date(start + 10_000).toISOString());
  now = start + 5_000;
  const handler = handlers.get("job:" + flushPageHtmlPublicationJob.key);
  assert.ok(handler);
  const capabilities: Record<string, unknown> = { cache, queue, serviceConfiguration: app.configuration };
  const flush = await handler.create({ get: key => capabilities[key] });
  await flush(first[0]!.payload, { signal: new AbortController().signal });
  assert.equal(published.length, 1);
  assert.equal(jobs.size, 2);
  for (let edit = 20; edit < 30; edit++) {
    now = start + edit * 250;
    generation = String(edit);
    await requestPageHtmlPublication(app, cache, [target]);
  }
  const pageWindows = [...jobs.values()].filter(job => job.job.key === flushPageHtmlPublicationJob.key);
  assert.equal(pageWindows.length, 2);
  assert.equal(pageWindows[1]?.runAt, new Date(start + 10_000).toISOString());
  await enqueueSiteHtmlPublication(queue);
  assert.equal([...jobs.values()].filter(job => job.job.key === flushSiteHtmlPublicationJob.key).length, 1);
  now = start + 10_000;
  await flush(pageWindows[1]!.payload, { signal: new AbortController().signal });
  assert.equal(published.length, 2);
  assert.notEqual(published[0], published[1]);
});

test("a saved page waits for its own generation and ignores a later published generation", async () => {
  const origin = "https://site.example";
  const target = { url: origin + "/ja-jp", locale: "ja-jp", generation: "1800000000001:expected" };
  const path = pageDocumentPathGenerationKey("site.example", "/ja-jp");
  let visible = "1800000000000:previous";
  const cache = testDouble<Cache>({ async getMany(keys) { return keys.map(key => key === path ? visible : null); } });
  let published = 0;
  const run = () => runPageHtmlWarm(cache, target, [origin], new AbortController().signal, undefined, undefined,
    async () => { published++; }, async () => []);
  await assert.rejects(run, /saved page generation is not yet visible/);
  assert.equal(published, 0);
  visible = target.generation;
  await run();
  assert.equal(published, 1);
  visible = "1800000000002:newer";
  await run();
  assert.equal(published, 1);
});

test("the same reconciled route inventory always enqueues the same site build", async () => {
  const jobs: EnqueueJobInput<unknown>[] = [];
  const queue = testDouble<Queue>({ enqueueBatch: undefined, async enqueue(input) { jobs.push(input); return {} as EnqueueReceipt; } });
  await enqueueSiteHtmlPublication(queue, undefined, 10);
  await enqueueSiteHtmlPublication(queue, undefined, 10);
  await enqueueSiteHtmlPublication(queue, undefined, 11);
  assert.deepEqual(jobs.slice(0, 6), jobs.slice(6, 12));
  assert.equal(new Set(jobs.slice(0, 6).map(job => job.idempotencyKey)).size, 6);
  assert.notEqual(jobs[0]?.idempotencyKey, jobs[12]?.idempotencyKey);
});

test("homepage archive jobs use the Payload generation and skip obsolete and non-homepage work", async t => {
  t.mock.method(Date, "now", () => 1_800_000_000_000);
  const origin = "https://site.example";
  const target = { url: `${origin}/ja-jp`, locale: "ja-jp" };
  const pathKey = pageDocumentPathGenerationKey("site.example", "/ja-jp");
  const htmlKey = htmlDocumentPathGenerationKey("site.example", "/ja-jp");
  const submitted: EnqueueJobInput<unknown>[] = [];
  let generation = "first", html = "first";
  const cache = testDouble<Cache>({ async getMany(keys) { return keys.map(key => key === pathKey ? generation : key === htmlKey ? html : null); } });
  const queue = testDouble<Queue>({ enqueueBatch: undefined, async enqueue(input) { submitted.push(input); return {} as EnqueueReceipt; } });
  const enqueue = () => enqueueHomepagePayloadArchive(cache, async () => queue, [target,
    { url: `${origin}/ja-jp/catalog`, locale: "ja-jp" },
    { url: "https://other.example/ja-jp", locale: "ja-jp" },
  ], [origin]);
  await enqueue();
  html = "second";
  await enqueue();
  generation = "second";
  await enqueue();
  assert.equal(submitted.length, 3);
  assert.ok(submitted.every(job => job.job === archiveHomepagePayloadJob));
  assert.equal(submitted[0]?.idempotencyKey, submitted[1]?.idempotencyKey);
  assert.notEqual(submitted[0]?.idempotencyKey, submitted[2]?.idempotencyKey);
  const work = (index: number) => submitted[index]!.payload as Parameters<typeof runHomepagePayloadArchive>[1];
  const archived: string[] = [];
  const archive = async ({ url }: { url: string }) => { archived.push(url); };
  await runHomepagePayloadArchive(cache, work(0), [origin], archive);
  await runHomepagePayloadArchive(cache, work(2), [origin], archive);
  assert.deepEqual(archived, [target.url]);
});
