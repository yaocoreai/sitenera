import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseEnv } from "node:util";
import ts from "typescript";
import { telemetryBindingName, telemetryDatasetName } from "@platform/telemetry/definition.ts";
import { siteTrafficDataset } from "@service/features/analytics/dataset.ts";
import * as entry from "@sitenera/service/workers-entry.ts";
import { createTranslationReleaseGeneration } from "@service/common/translation/service.ts";
import { translationLocaleGenerationKey } from "@platform/http/cache-control.ts";
import { cloudflareConfigPath, verifyCloudflareDeployOrigin, verifyCloudflarePublicationBindings, verifyWorkersStaticCacheProfile } from "../scripts/maintenance/cloudflare.ts";
import { preserveCloudflareSameOriginThemeAssets, stageCloudflareThemeAssets } from "../scripts/worker/theme-assets.mjs";

test("Cloudflare template accepts local Admin requests and leaves remote storage and analytics unconfigured", async () => {
  const env = parseEnv(await readFile(new URL("../../../.env.cloudflare.example", import.meta.url), "utf8"));
  assert.equal(env.SERVICE_ORIGINS, "http://localhost:3000,http://localhost:3001");
  for (const key of ["S3_ENDPOINT", "S3_PUBLIC_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "TELEMETRY_ACCOUNT_ID", "TELEMETRY_API_TOKEN"]) {
    assert.ok(!env[key], key);
  }
});

test("remote Cloudflare access requires a private binding profile", async t => {
  const root = await mkdtemp(join(tmpdir(), "cloudflare-profile-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(cloudflareConfigPath(root), join(root, "wrangler.jsonc"));
  assert.throws(() => cloudflareConfigPath(root, { requirePrivate: true }), /Configure wrangler\.local\.jsonc/);
  const profile = join(root, "wrangler.local.jsonc");
  await writeFile(profile, "{}");
  assert.equal(cloudflareConfigPath(root), profile);
  assert.equal(cloudflareConfigPath(root, { requirePrivate: true }), profile);
});

test("Cloudflare binds the current analytics dataset and exports its migrated SQLite coordinator", async () => {
  const path = new URL("../../../wrangler.jsonc", import.meta.url);
  const parsed = ts.parseConfigFileTextToJson(path.pathname, await readFile(path, "utf8"));
  assert.equal(parsed.error, undefined);
  const config = parsed.config.env.cloudflare;
  const dataset = config.analytics_engine_datasets.find((item: { binding: string }) => item.binding === telemetryBindingName(siteTrafficDataset));
  assert.ok(dataset, "Analytics Engine must be bound in env.cloudflare");
  assert.equal(dataset.dataset, telemetryDatasetName(siteTrafficDataset));
  const coordinator = config.durable_objects.bindings.find((item: { name: string }) => item.name === "COORDINATION");
  assert.ok(coordinator, "The coordination binding must be configured");
  assert.equal(typeof entry[coordinator.class_name as keyof typeof entry], "function");
  assert.ok(config.migrations.some((migration: { new_sqlite_classes?: string[] }) => migration.new_sqlite_classes?.includes(coordinator.class_name)));
  const archive = config.durable_objects.bindings.find((item: { name: string }) => item.name === "DOCUMENT_ARCHIVE");
  assert.ok(archive, "The document archive binding must be configured");
  assert.equal(typeof entry[archive.class_name as keyof typeof entry], "function");
  assert.ok(config.migrations.some((migration: { new_sqlite_classes?: string[] }) => migration.new_sqlite_classes?.includes(archive.class_name)));
  const publication = config.durable_objects.bindings.find((item: { name: string }) => item.name === "TRANSLATION_PUBLICATION");
  assert.ok(publication, "The translation publication binding must be configured");
  assert.equal(typeof entry[publication.class_name as keyof typeof entry], "function");
  assert.ok(config.migrations.some((migration: { new_sqlite_classes?: string[] }) => migration.new_sqlite_classes?.includes(publication.class_name)));
  const versions = config.durable_objects.bindings.find((item: { name: string }) => item.name === "DOCUMENT_VERSION_PUBLICATION");
  assert.ok(versions, "The document version publication binding must be configured");
  assert.equal(typeof entry[versions.class_name as keyof typeof entry], "function");
  assert.ok(config.migrations.some((migration: { new_sqlite_classes?: string[] }) => migration.new_sqlite_classes?.includes(versions.class_name)));
});

test("translation publication rejects older revisions and resumes a failed KV write after restart", async t => {
  let now = 10_000;
  t.mock.method(Date, "now", () => now);
  const locale = "ja-jp";
  const older = createTranslationReleaseGeneration();
  const newer = createTranslationReleaseGeneration();
  const values = new Map<string, unknown>();
  let alarm: number | undefined;
  const state = { storage: {
    async get<T>(key: string) { return values.get(key) as T | undefined; },
    async put<T>(key: string, value: T) { values.set(key, structuredClone(value)); },
    async setAlarm(time: number) { alarm = time; },
    async deleteAlarm() { alarm = undefined; },
  } };
  const writes: string[] = [];
  const env = { SERVICE_CACHE: { async put(key: string, generation: string) {
    assert.equal(key, translationLocaleGenerationKey(locale));
    writes.push(generation);
    if (writes.length === 1) throw new Error("KV write unavailable");
  } } };
  let publication = new entry.TranslationPublicationDurableObject(state, env);
  const publish = (sequence: number, generation: string) => publication.fetch(new Request("https://translation-publication.internal/", {
    method: "POST", body: JSON.stringify({ locale, sequence, generation }),
  }));
  assert.equal((await publish(2, newer)).status, 202);
  assert.equal((await publish(1, older)).status, 409);
  assert.deepEqual(writes, [newer]);
  assert.ok(alarm && alarm > now);

  now = alarm;
  publication = new entry.TranslationPublicationDurableObject(state, env);
  await publication.alarm();
  assert.equal((await publish(2, newer)).status, 204);
  assert.equal((await publish(1, older)).status, 409);
  assert.equal(alarm, undefined);
  assert.deepEqual(writes, [newer, newer]);

  const third = createTranslationReleaseGeneration();
  const latest = createTranslationReleaseGeneration();
  const attempts = await Promise.all([publish(3, third), publish(4, latest)]);
  assert.equal(attempts[1]?.status, 202);
  assert.ok(attempts[0]?.status === 202 || attempts[0]?.status === 409);
  assert.deepEqual(writes, [newer, newer]);
  assert.ok(alarm && alarm > now);
  now = alarm;
  await publication.alarm();
  assert.deepEqual(writes, [newer, newer, latest]);
  assert.equal((await publish(3, third)).status, 409);
});

test("the migration pause fences HTTP, scheduled and queue handlers", async () => {
  const environment = { SITENERA_MIGRATION_PAUSED: "true" };
  const fetch = entry.createWorkersFetchHandler(async () => {
    throw new Error("The application should not receive requests");
  });
  assert.equal((await fetch(new Request("https://example.com/"), environment)).status, 503);
  assert.equal(await entry.scheduled({}, environment), undefined);
  let retried = 0;
  assert.deepEqual(await entry.queue({
    messages: [{ body: {}, ack() { assert.fail("A paused message cannot be acknowledged"); }, retry() { retried++; } }],
  }, environment), { processed: 0, retried: 1, deadLettered: 0 });
  assert.equal(retried, 1);
});

test("the visitor consent route resolves trusted Worker geography before Astro and storage", async () => {
  const fetch = entry.createWorkersFetchHandler(async () => {
    throw new Error("The consent route should bypass Astro");
  });
  const root = "https://example.com/_/public/visit-consent";
  const environment = { CLOUDFLARE_STATIC_DOCUMENT_URLS: root };
  for (const [cf, mode] of [
    [{ country: "US" }, "open"],
    [{ country: "US", isEUCountry: "1" }, "opt-in"],
    [{ country: "CH" }, "opt-out"],
    [{ country: "CA", regionCode: "ON" }, "open"],
    [{ country: "CA", regionCode: "QC" }, "opt-in"],
    [{}, "opt-in"],
  ] as const) {
    const request = Object.assign(new Request(root + "?country=CH", { headers: { "cf-ipcountry": "US" } }), { cf });
    const response = await fetch(request, environment);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("set-cookie"), null);
    assert.deepEqual(await response.json(), { mode });
  }
  const head = await fetch(new Request(root, { method: "HEAD" }), environment);
  const refused = await fetch(Object.assign(new Request(root + "?version=2", { headers: { cookie: "wu_a=previous" } }),
    { cf: { country: "DE" } }), environment);
  assert.match(refused.headers.get("set-cookie") ?? "", /^wu_a=;.*Max-Age=0/);
  const refusedScoped = await fetch(Object.assign(new Request(root + "?version=2", {
    headers: { cookie: "wu_a_public=previous; wu_a=legacy" },
  }), { cf: { country: "DE" } }), environment);
  assert.ok(refusedScoped.headers.getSetCookie().some(line => /^wu_a_public=; Path=\/_\/public; Max-Age=0;/.test(line)));
  assert.ok(refusedScoped.headers.getSetCookie().some(line => /^wu_a=; Path=\/; Max-Age=0;/.test(line)));
  const open = await fetch(Object.assign(new Request(root + "?version=2", { headers: { cookie: "wu_a=previous" } }),
    { cf: { country: "US" } }), environment);
  assert.equal(open.headers.get("set-cookie"), null);
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal((await fetch(new Request(root, { method: "POST" }), environment)).status, 405);
  assert.equal((await fetch(new Request(root), { SITENERA_MIGRATION_PAUSED: "true" })).status, 503);
});
test("Cloudflare deployment refuses a different public origin and missing publication bindings", () => {
  const origin = "https://site.example";
  assert.throws(() => verifyCloudflareDeployOrigin(undefined, [origin], false), /exact public HTTPS origin/);
  assert.throws(() => verifyCloudflareDeployOrigin(`${origin}/ja-jp`, [origin], true), /exact public HTTPS origin/);
  assert.throws(() => verifyCloudflareDeployOrigin(origin, ["https://test.example", origin], true), /first SERVICE_ORIGINS entry/);
  assert.doesNotThrow(() => verifyCloudflareDeployOrigin(undefined, [origin], true));
  assert.doesNotThrow(() => verifyCloudflareDeployOrigin(origin, [origin, "https://admin.site.example"], false));

  const bindings = [{ name: "TRANSLATION_PUBLICATION", class_name: "TranslationPublicationDurableObject" }];
  const profile = { durable_objects: { bindings } };
  assert.throws(() => verifyCloudflarePublicationBindings({}, {}), /TRANSLATION_PUBLICATION binding/);
  assert.doesNotThrow(() => verifyCloudflarePublicationBindings(profile, {}));
  assert.throws(() => verifyCloudflarePublicationBindings(profile, { CLOUDFLARE_DOCUMENT_ARCHIVE_HOSTS: "site.example" }), /DOCUMENT_ARCHIVE binding/);
  assert.throws(() => verifyCloudflarePublicationBindings(profile, { CLOUDFLARE_DOCUMENT_VERSION_EPOCH: "v1" }), /DOCUMENT_VERSION_PUBLICATION binding/);
  bindings.push({ name: "DOCUMENT_VERSION_PUBLICATION", class_name: "DocumentVersionPublicationDurableObject" });
  assert.doesNotThrow(() => verifyCloudflarePublicationBindings(profile, { CLOUDFLARE_DOCUMENT_VERSION_EPOCH: "v1" }));
});

test("Workers Cache pilot profiles isolate one host and reject routing overrides", () => {
  const origin = "https://site.example";
  const config = {
    cache: { enabled: true }, routes: [{ pattern: "site.example", custom_domain: true }],
    workers_dev: false, preview_urls: false, r2_buckets: [{ binding: "STORAGE" }],
  };
  const environment = {
    NODE_ENV: "production", CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: origin, CLOUDFLARE_DOCUMENT_EDGE_HOSTS: "site.example",
    CLOUDFLARE_STATIC_DOCUMENT_URLS: `${origin}/ja-jp`, CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: `${origin}/ja-jp`,
  };
  const returning = { ...environment, CLOUDFLARE_STATIC_WORKERS_CACHE_RETURNING: "true" };
  assert.doesNotThrow(() => verifyWorkersStaticCacheProfile({}, {}, []));
  assert.doesNotThrow(() => verifyWorkersStaticCacheProfile(config, environment, ["--dry-run"]));
  assert.doesNotThrow(() => verifyWorkersStaticCacheProfile(config, returning, ["--dry-run"]));
  assert.throws(() => verifyWorkersStaticCacheProfile({}, { CLOUDFLARE_STATIC_WORKERS_CACHE_RETURNING: "true" }, []), /requires CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN/);
  assert.throws(() => verifyWorkersStaticCacheProfile(config, environment, ["--route=other.example/*"]), /routing and bindings/);
  assert.throws(() => verifyWorkersStaticCacheProfile(config, { ...environment, CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN: "https://other.example" }, []), /exactly one matching/);
  assert.throws(() => verifyWorkersStaticCacheProfile({ ...config, routes: [...config.routes, { pattern: "other.example", custom_domain: true }] }, environment, []), /exactly one matching/);
  assert.throws(() => verifyWorkersStaticCacheProfile({ ...config, preview_urls: true }, environment, []), /disable public preview/);
  assert.throws(() => verifyWorkersStaticCacheProfile({ ...config, cache: { enabled: true, cross_version_cache: true } }, environment, []), /version-scoped/);
  assert.throws(() => verifyWorkersStaticCacheProfile({ ...config, exports: { default: { cache: { enabled: false } } } }, returning, []), /version-scoped/);

  assert.throws(() => verifyWorkersStaticCacheProfile({ ...config, r2_buckets: [] }, environment, []), /STORAGE R2 binding/);
  assert.throws(() => verifyWorkersStaticCacheProfile(config, { ...environment, CLOUDFLARE_DOCUMENT_EDGE_HOSTS: "other.example" }, []), /CLOUDFLARE_DOCUMENT_EDGE_HOSTS/);
  for (const pages of [undefined, `${origin}/en-us`, `${origin}/ja-jp?ticket=draft`, "https://other.example/*"]) {
    assert.throws(() => verifyWorkersStaticCacheProfile(config, { ...environment, CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: pages }, []), /shared public document address/);
  }
  for (const [staticUrls, consentUrls] of [
    [`${origin}/*`, `${origin}/ja-jp`], [`${origin}/ja-jp`, `${origin}/*`], [`${origin}/*`, `${origin}/*`],
  ]) {
    assert.doesNotThrow(() => verifyWorkersStaticCacheProfile(config, {
      ...environment, CLOUDFLARE_STATIC_DOCUMENT_URLS: staticUrls, CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS: consentUrls,
    }, []));
  }
});

test("a theme asset cutover keeps old same-origin files out of the dedicated asset host", async t => {
  const root = await mkdtemp(join(tmpdir(), "cloudflare-theme-cutover-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const build = join(root, "build");
  const staging = join(root, "packages");
  const client = join(build, "client", "_astro");
  const origin = "https://assets.example.com";
  const oldName = "app.oldhash1.js";
  const currentName = "app.newhash1.js";
  await mkdir(client, { recursive: true });
  await mkdir(join(build, "server"), { recursive: true });
  await writeFile(join(client, oldName), "old build");
  preserveCloudflareSameOriginThemeAssets(origin, build, staging);
  await rm(client, { recursive: true });
  await mkdir(client);
  await writeFile(join(client, currentName), "current build");
  const first = stageCloudflareThemeAssets(origin, build, staging);
  const dedicated = join(first.destination, "public", "_astro");
  assert.equal(await readFile(join(client, oldName), "utf8"), "old build");
  const headers = join(build, "client", "_headers");
  assert.match(await readFile(headers, "utf8"), /\/_astro\/\*\n  Cache-Control: public, max-age=31536000, immutable/);
  assert.equal(await readFile(join(dedicated, currentName), "utf8"), "current build");
  await assert.rejects(readFile(join(dedicated, oldName)), { code: "ENOENT" });

  preserveCloudflareSameOriginThemeAssets(origin, build, staging);
  const exported = join(root, "previous-release", "_astro");
  await mkdir(exported, { recursive: true });
  await writeFile(join(exported, "layout.deployed1.css"), "deployed layout");
  preserveCloudflareSameOriginThemeAssets(origin, build, staging, exported);
  await rm(client, { recursive: true });
  await mkdir(client);
  const customHeaders = "/*\n  Cache-Control: private\n";
  await writeFile(headers, customHeaders);
  await writeFile(join(client, "app.nextrelease.js"), "next build");
  stageCloudflareThemeAssets(origin, build, staging);
  assert.equal(await readFile(headers, "utf8"), customHeaders);
  assert.equal(await readFile(join(client, "layout.deployed1.css"), "utf8"), "deployed layout");
  assert.equal(await readFile(join(client, oldName), "utf8"), "old build");
  await assert.rejects(readFile(join(client, currentName)), { code: "ENOENT" });
  assert.equal(await readFile(join(dedicated, currentName), "utf8"), "current build");
  await assert.rejects(readFile(join(dedicated, "layout.deployed1.css")), { code: "ENOENT" });
});

test("a same-origin asset route serves retained and new files without routing pages to the asset Worker", async t => {
  const root = await mkdtemp(join(tmpdir(), "cloudflare-theme-asset-route-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const build = join(root, "build");
  const current = join(build, "client", "_astro");
  const previous = join(root, "previous", "_astro");
  const staging = join(root, "packages");
  const origin = "https://site.example.com";
  await mkdir(current, { recursive: true });
  await mkdir(previous, { recursive: true });
  await mkdir(join(build, "server"), { recursive: true });
  await writeFile(join(current, "app.newhash1.js"), "new build");
  await writeFile(join(previous, "app.oldhash1.js"), "public rollback build");
  preserveCloudflareSameOriginThemeAssets(origin, build, staging, previous);

  const release = stageCloudflareThemeAssets(origin, build, staging, true);
  const config = JSON.parse(await readFile(join(release.destination, "wrangler.json"), "utf8"));
  assert.deepEqual(config.routes, [origin + "/_astro/*"]);
  assert.equal(config.main, undefined);
  assert.equal(config.cache, undefined);
  assert.equal(release.files, 2);
  const dedicated = join(release.destination, "public", "_astro");
  assert.equal(await readFile(join(dedicated, "app.oldhash1.js"), "utf8"), "public rollback build");
  assert.equal(await readFile(join(dedicated, "app.newhash1.js"), "utf8"), "new build");
  const pageRelease = JSON.parse(await readFile(join(build, "server", "theme-assets.json"), "utf8"));
  assert.equal(pageRelease.origin, origin);
  await assert.rejects(readFile(join(build, "client", pageRelease.marker.slice(1))), { code: "ENOENT" });
});
