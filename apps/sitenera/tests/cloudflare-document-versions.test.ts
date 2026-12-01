import assert from "node:assert/strict";
import test from "node:test";
import { runCacheCommand } from "@platform/cache/clear.ts";
import { DocumentVersionPublicationDurableObject } from "@platform/cache/document-version-publisher.ts";
import { documentVersionAddress } from "@platform/cache/document-versions.ts";
import { migrateDocumentVersions, openCache } from "@platform/cache/workers.ts";
import { documentGenerationKey, htmlDocumentGenerationKey, htmlDocumentPathGenerationKey, localeRoutingCacheGenerationKey,
  pageDocumentPathGenerationKey, translationLocaleGenerationKey } from "@platform/http/cache-control.ts";

const epoch = "test";
const site = documentVersionAddress(epoch, documentGenerationKey)!.key;

function publicationStorage() {
  const stored = new Map<string, unknown>();
  let alarm: number | undefined;
  return {
    time: () => alarm,
    storage: {
      async get<T>(key: string) { return stored.get(key) as T | undefined; },
      async put<T>(key: string, value: T) { stored.set(key, structuredClone(value)); },
      async setAlarm(when: number) { alarm = when; },
      async deleteAlarm() { alarm = undefined; },
    },
  };
}

test("document publication waits for KV, coalesces fields and retries persisted work", async t => {
  let now = 10_000;
  t.mock.method(Date, "now", () => now);
  const state = publicationStorage();
  const writes: unknown[] = [];
  let rejectWrite = true;
  const env = { CLOUDFLARE_DOCUMENT_VERSION_EPOCH: epoch, SERVICE_CACHE: {
    async get(key: string) { assert.equal(key, site); return '{"entries":"original"}'; },
    async put(key: string, value: string) {
      assert.equal(key, site);
      if (rejectWrite) throw new Error("KV unavailable");
      writes.push(JSON.parse(value));
    },
  } };
  let publisher = new DocumentVersionPublicationDurableObject(state, env);
  const update = (field: string, value: string) => publisher.fetch(new Request("https://versions.internal/", {
    method: "POST", body: JSON.stringify({ key: site, field, value }),
  }));
  const status = (sequence: number) => publisher.fetch(new Request("https://versions.internal/?requested=" + sequence));
  const first = await update("routing", "routes");
  assert.equal(first.status, 202);
  const second = await update("html", "clear");
  assert.equal(second.status, 202);
  assert.equal((await status(2)).status, 202);
  assert.deepEqual(writes, []);
  now = state.time()!;
  rejectWrite = false;
  publisher = new DocumentVersionPublicationDurableObject(state, env);
  await publisher.alarm();
  assert.deepEqual(writes, [{ entries: "original", routing: "routes", html: "clear" }]);
  assert.equal((await status(1)).status, 204);
  assert.equal((await status(2)).status, 204);
  assert.equal(state.time(), undefined);
});

test("packed Workers cache reads three physical keys and preserves versions through cache clear and rollback", async () => {
  const host = "example.test";
  const path = "/ja-jp";
  const payload = pageDocumentPathGenerationKey(host, path)!;
  const htmlPage = htmlDocumentPathGenerationKey(host, path)!;
  const translation = translationLocaleGenerationKey("ja-jp");
  const logical = [documentGenerationKey, localeRoutingCacheGenerationKey, htmlDocumentGenerationKey, payload, htmlPage, translation];
  const raw = new Map(logical.map((key, index) => [key, "legacy-" + index]));
  const reads: string[][] = [];
  async function get(key: string): Promise<string | null>;
  async function get(keys: string[]): Promise<Map<string, string | null>>;
  async function get(input: string | string[]) {
    if (Array.isArray(input)) {
      reads.push(input);
      return new Map(input.map(key => [key, raw.get(key) ?? null]));
    }
    return raw.get(input) ?? null;
  }
  const kv = {
    get,
    async put(key: string, value: string) { raw.set(key, value); },
    async delete(key: string) { raw.delete(key); },
    async list() { return { list_complete: true, keys: [...raw.keys()].map(name => ({ name })) }; },
  };
  const publishers = new Map<string, DocumentVersionPublicationDurableObject>();
  const actorEnv = { CLOUDFLARE_DOCUMENT_VERSION_EPOCH: epoch, SERVICE_CACHE: kv };
  const env = { ...actorEnv, DOCUMENT_VERSION_PUBLICATION: {
    idFromName: (key: string) => key,
    get(key: string) {
      let publisher = publishers.get(key);
      if (!publisher) {
        publisher = new DocumentVersionPublicationDurableObject(publicationStorage(), actorEnv);
        publishers.set(key, publisher);
      }
      return { fetch: (url: string, init?: RequestInit) => publisher.fetch(new Request(url, init)) };
    },
  } };
  const cache = await openCache(env);
  await assert.rejects(cache.getMany(logical), /not initialized/);
  assert.deepEqual(await migrateDocumentVersions(kv, epoch, "pack"), { records: 2, versions: 5 });
  await assert.rejects(migrateDocumentVersions(kv, epoch, "pack"), /unused/);
  reads.length = 0;
  assert.deepEqual(await cache.getMany(logical), logical.map((_, i) => "legacy-" + i));
  assert.equal(reads.length, 1);
  assert.equal(reads[0]?.length, 3);

  await cache.put("ordinary", "value");
  await runCacheCommand({ action: "clear", deployment: "workers", environment: env });
  assert.equal(await cache.get("ordinary"), null);
  assert.notEqual(await cache.get(documentGenerationKey), "legacy-0");
  assert.equal(await cache.get(payload), "legacy-3");
  assert.equal(await cache.get(htmlPage), "legacy-4");
  assert.ok(!(await cache.list()).includes(site));
  assert.deepEqual(await migrateDocumentVersions(kv, epoch, "unpack"), { records: 2, versions: 5 });
  const legacy = await openCache({ SERVICE_CACHE: kv });
  assert.deepEqual(await legacy.getMany(logical), await cache.getMany(logical));
});
