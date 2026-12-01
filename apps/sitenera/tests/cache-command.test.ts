import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe, it } from "node:test";
import { createFileCache, forgetFileCache, openCache } from "@platform/cache/standalone.ts";
import { publicationCacheBypassed, readPublicationCache, withPublicationRead } from "@platform/cache/publication-read.ts";
import { openRedisCache, prepareRedisCacheConnection, withRedis } from "@platform/cache/redis.ts";
import { readRepositoryRoot, repositoryRootFrom, resolveRepositoryPath } from "@platform/environment/repository.ts";
import {
  cacheBackend,
  clearFileCache,
  clearKvCache,
  clearRedisCache,
  hasKvNamespaces,
  redisCachePrefix,
  runCacheCommand,
} from "../scripts/cache/run.ts";

const projectRoot = resolve(import.meta.dirname, "../../..");

describe("cache commands", () => {
  it("bypasses publication Redis only for requests that have read no shared publication data", async () => {
    const connectionError = new Error("Connection is closed.");
    const disconnected = async () => { throw connectionError; };
    const load = async () => "published";
    const miss = () => null;
    await Promise.all([
      withPublicationRead(async () => {
        assert.equal(await readPublicationCache(disconnected, miss), null);
        assert.equal(publicationCacheBypassed(), true);
        assert.equal(await readPublicationCache(load, miss), null);
      }),
      withPublicationRead(async () => {
        assert.equal(await readPublicationCache(load, miss), "published");
        await assert.rejects(readPublicationCache(disconnected, miss), connectionError);
        assert.equal(publicationCacheBypassed(), false);
      }),
    ]);
    await withPublicationRead(async () => {
      const pending = Promise.withResolvers<string>();
      const shared = readPublicationCache(() => pending.promise, miss);
      assert.equal(await readPublicationCache(disconnected, miss), null);
      pending.resolve("old snapshot");
      assert.equal(await shared, null);
    });
    await assert.rejects(readPublicationCache(disconnected, miss), connectionError);
    await withPublicationRead(async () => {
      await assert.rejects(readPublicationCache(async () => { throw new Error("Invalid cache key"); }, miss), /Invalid cache key/);
      assert.equal(publicationCacheBypassed(), false);
    });
  });

  it("discards reads started before publication recovery made shared state current", async () => {
    let checked = false;
    let reads = 0;
    const prior = Promise.withResolvers<string>();
    const read = () => ++reads === 1 ? prior.promise : Promise.resolve("current snapshot");
    const recover = () => checked ? undefined : async () => { checked = true; return true; };
    await withPublicationRead(async () => {
      const result = readPublicationCache(read, () => null);
      checked = true;
      prior.resolve("old snapshot");
      assert.equal(await result, "current snapshot");
      assert.equal(reads, 2);
    }, recover);

    await withPublicationRead(async () => {
      const result = await readPublicationCache(read, () => null);
      assert.equal(result, null);
      assert.equal(publicationCacheBypassed(), true);
    }, () => async () => false);
  });

  it("shares the startup Redis connection with a separately loaded request bundle", {
    skip: !process.env.TEST_REDIS_URL,
  }, async () => {
    const url = process.env.TEST_REDIS_URL!;
    const module = new URL("../../../packages/platform/cache/redis.ts", import.meta.url);
    module.searchParams.set("request-bundle", "1");
    const requestBundle: typeof import("@platform/cache/redis.ts") = await import(module.href);
    const [, requestClient] = await Promise.all([
      prepareRedisCacheConnection({ CACHE_REDIS_URL: url }),
      requestBundle.withRedis("cache", url, async client => client),
    ]);
    const startupClient = await withRedis("cache", url, async client => client);
    assert.equal(requestClient, startupClient);
  });

  it("routes publication cache keys and atomic operations to a separate Redis database", {
    skip: !process.env.TEST_REDIS_URL || !process.env.TEST_PUBLICATION_REDIS_URL,
  }, async () => {
    const environment = {
      APP_NAME: "publication-cache-" + randomUUID(),
      CACHE_REDIS_URL: process.env.TEST_REDIS_URL!,
      CACHE_PUBLICATION_REDIS_URL: process.env.TEST_PUBLICATION_REDIS_URL!,
    };
    const cache = await openCache(environment);
    const ordinary = await openRedisCache(environment.CACHE_REDIS_URL, environment.APP_NAME);
    const publication = await openRedisCache(environment.CACHE_PUBLICATION_REDIS_URL, environment.APP_NAME);
    const state = ["consent-mode:US", "page-document-generation:entries", "page-document-generation:locales",
      "page-document-generation:html", "page-document-generation:path:example.test/ja", "page-document-generation:html:example.test/ja"] as const;
    const generation = "cms-translation-generation:ja";
    const key = "page-document:example.test/ja";
    const snapshotPrefix = "public-page-snapshot:v2:example.test:ja:";
    const snapshotKey = snapshotPrefix + "-:vcurrent";
    const html = '{"locale":"ja","body":"published"}';
    try {
      await cache.putMany!([["session:sample", "sample"], ["entry:sample", "cms"], [generation, "current"], ["file-paths", "[]"], [key, html]]);
      assert.deepEqual(await ordinary.list(), ["session:sample"]);
      assert.deepEqual(await cache.getMany([key, "session:sample", generation, "session:missing", key]), [html, "sample", "current", null, html]);
      assert.deepEqual(await cache.compareAndSwap!([
        [key, "wrong", "stale"], ["session:sample", "sample", "changed"],
      ]), [false, true]);
      assert.equal(await cache.putIfVersionsMatch!(snapshotKey, "payload", [[generation, "current"]], 60), true);
      assert.equal(await cache.getVersionedSnapshot!(["file-paths", state[1], generation], 1, snapshotPrefix)
        .then(result => result?.snapshot?.value), "payload");
      assert.equal(await cache.getVersionedDocument!({
        stateKeys: state, documentPrefix: key, documentSuffix: "", consentToken: "", generationPrefix: "cms-translation-generation:",
      }).then(result => result?.value.generation), "current");
      const release = await cache.acquireLease!("public-page-snapshot-build:example.test", 5_000);
      assert.ok(release);
      assert.ok(await publication.get("public-page-snapshot-build:example.test"));
      await release();
      await ordinary.delete("session:sample");
      assert.equal(await cache.get(key), html);
      assert.deepEqual((await cache.list()).sort(), [generation, "file-paths", key, snapshotKey, "entry:sample"].sort());
      await cache.put("page-document:example.test/ja?q=a", html);
      assert.deepEqual(await cache.listByPrefix!(["page-document:example.test/ja?"]), ["page-document:example.test/ja?q=a"]);
      assert.deepEqual(await cache.listByPrefix!(["entry:", "page-document:"]), ["entry:sample", key, "page-document:example.test/ja?q=a"]);
    } finally {
      await runCacheCommand({ action: "clear", deployment: "standalone", environment });
      assert.deepEqual(await ordinary.list(), []);
      assert.deepEqual(await publication.list(), []);
    }
  });

  it("shares Redis cache leases and only releases the current owner's lease", {
    skip: !process.env.TEST_REDIS_URL,
  }, async () => {
    const namespace = "lease-" + randomUUID();
    const first = await openRedisCache(process.env.TEST_REDIS_URL!, namespace);
    const second = await openRedisCache(process.env.TEST_REDIS_URL!, namespace);
    const key = "document-render:test";
    try {
      const release = await first.acquireLease!(key, 5_000);
      assert.equal(typeof release, "function");
      assert.equal(await second.acquireLease!(key, 5_000), null);
      await release!();
      const replacement = await second.acquireLease!(key, 5_000);
      assert.equal(typeof replacement, "function");
      await release!();
      assert.equal(await first.acquireLease!(key, 5_000), null);
      await replacement!();
      assert.equal(await first.get(key), null);
    } finally {
      await first.delete(key);
    }
  });

  it("notifies a Redis lease watcher when the owner releases the matching key", {
    skip: !process.env.TEST_REDIS_URL,
  }, async () => {
    const namespace = "lease-events-" + randomUUID();
    const publisher = await openRedisCache(process.env.TEST_REDIS_URL!, namespace);
    const subscriber = await openRedisCache(process.env.TEST_REDIS_URL!, namespace);
    const key = "document-render:watched";
    const otherKey = "document-render:other";
    const { promise, resolve } = Promise.withResolvers<void>();
    let notifications = 0;
    const watcher = subscriber.watchLeaseRelease!(key, () => { notifications++; resolve(); });
    try {
      const started = Date.now();
      while (!watcher.ready() && Date.now() - started < 5_000) await delay(10);
      assert.ok(watcher.ready());
      const release = await publisher.acquireLease!(key, 5_000);
      const otherRelease = await publisher.acquireLease!(otherKey, 5_000);
      assert.equal(typeof release, "function");
      assert.equal(typeof otherRelease, "function");
      await otherRelease!();
      await release!();
      await Promise.race([promise, delay(2_000).then(() => { assert.fail("No Redis lease notification"); })]);
      assert.equal(notifications, 1);
      assert.equal(await subscriber.get(key), null);
    } finally {
      watcher.close();
      await Promise.all([publisher.delete(key), publisher.delete(otherKey)]);
    }
  });

  it("only fills an empty Redis cache key", {
    skip: !process.env.TEST_REDIS_URL,
  }, async () => {
    const namespace = "cache-refill-" + randomUUID();
    const cache = await openRedisCache(process.env.TEST_REDIS_URL!, namespace);
    const key = "public-routing";
    try {
      assert.equal(await cache.putIfAbsent!(key, "first"), true);
      await cache.put(key, "published");
      assert.equal(await cache.putIfAbsent!(key, "stale"), false);
      assert.equal(await cache.get(key), "published");
    } finally {
      await cache.delete(key);
    }
  });

  it("updates and deletes Redis cache values only when they match the expected value", {
    skip: !process.env.TEST_REDIS_URL,
  }, async () => {
    const cache = await openRedisCache(process.env.TEST_REDIS_URL!, "cache-compare-" + randomUUID());
    try {
      await cache.put("published", "fresh");
      await cache.put("empty-string", "");
      assert.deepEqual(await cache.compareAndSwap!([
        ["published", null, "stale"], ["empty-string", "", "updated"], ["absent", null, "refilled"],
      ]), [false, true, true]);
      assert.deepEqual(await cache.compareAndSwap!([
        ["published", "stale", null], ["absent", "refilled", null],
      ]), [false, true]);
      assert.deepEqual(await cache.getMany(["published", "empty-string", "absent"]), ["fresh", "updated", null]);
    } finally {
      await Promise.all(["published", "empty-string", "absent"].map(key => cache.delete(key)));
    }
  });

  it("reads a versioned Redis snapshot with its routing and generation values", {
    skip: !process.env.TEST_REDIS_URL,
  }, async () => {
    const cache = await openRedisCache(process.env.TEST_REDIS_URL!, "snapshot-version-" + randomUUID());
    const keys = ["catalog", "entries", "route", "path", "translation"];
    const prefix = "snapshot:";
    const original = prefix + "vabc:-:v:vja-2";
    try {
      await cache.putMany!([["catalog", "files"], ["entries", "abc"], ["path", ""], ["translation", "ja-2"]]);
      const versions = [["entries", "abc"], ["route", null], ["path", ""], ["translation", "ja-2"]] as const;
      assert.equal(await cache.putIfVersionsMatch!(original, "body", versions, 60), true);
      assert.deepEqual(await cache.getVersionedSnapshot!(keys, 1, prefix), {
        values: ["files", "abc", null, "", "ja-2"], snapshot: { key: original, value: "body" },
      });
      await cache.put("translation", "ja-3");
      assert.equal(await cache.putIfVersionsMatch!(original, "stale body", versions, 60), false);
      assert.equal(await cache.get(original), "body");
      assert.deepEqual((await cache.getVersionedSnapshot!(keys, 1, prefix))?.snapshot, { key: prefix + "vabc:-:v:vja-3", value: null });
      await cache.put("route", "");
      assert.equal(await cache.putIfVersionsMatch!(original, "wrong routing version", [
        ...versions.slice(0, 3), ["translation", "ja-3"],
      ], 60), false);
      await cache.delete("route");
      await cache.put("translation", "invalid:version");
      assert.deepEqual(await cache.getVersionedSnapshot!(keys, 1, prefix), { values: ["files", "abc", null, "", "invalid:version"] });
    } finally {
      await Promise.all([...keys, original].map(key => cache.delete(key)));
    }
  });

  it("reads a Redis snapshot and its current locale generation together", {
    skip: !process.env.TEST_REDIS_URL,
  }, async () => {
    const namespace = "snapshot-" + randomUUID();
    const cache = await openRedisCache(process.env.TEST_REDIS_URL!, namespace);
    const publisher = await openRedisCache(process.env.TEST_REDIS_URL!, namespace);
    const prefix = "cms-translation-generation:";
    const key = "page-document:blog.example/fr";
    const generationKey = prefix + "fr";
    const snapshot = JSON.stringify({ locale: "FR", translationGeneration: null, body: "snapshot" });
    try {
      assert.equal(await cache.get(key), null);
      const [values, missing] = await Promise.all([
        cache.getMany([key, generationKey]),
        cache.getWithLocaleGeneration!(key, prefix),
      ]);
      assert.deepEqual(values, [null, null]);
      assert.deepEqual(missing, { snapshot: null, locale: null, generation: null });
      await cache.put(key, snapshot);
      assert.deepEqual(await cache.getWithLocaleGeneration!(key, prefix), { snapshot, locale: "FR", generation: null });
      await publisher.put(generationKey, "published");
      assert.deepEqual(await cache.getWithLocaleGeneration!(key, prefix), { snapshot, locale: "FR", generation: "published" });
      const legacy = JSON.stringify({ body: "legacy", locale: "fr" });
      await publisher.putMany!([[key, legacy], [generationKey, "next"]]);
      assert.deepEqual(await cache.getMany([generationKey, key]), ["next", legacy]);
      assert.deepEqual(await cache.getWithLocaleGeneration!(key, prefix), { snapshot: legacy, locale: null, generation: null });
    } finally {
      await Promise.all([cache.delete(key), cache.delete(generationKey)]);
    }
  });

  it("looks up the current Redis document and consent variant in one operation", {
    skip: !process.env.TEST_REDIS_URL,
  }, async () => {
    const cache = await openRedisCache(process.env.TEST_REDIS_URL!, "document-" + randomUUID());
    const stateKeys = ["mode", "documents", "routing", "html", "path", "html-path"] as const;
    const documentPrefix = "page-document:blog.example/ja-jp cms-locale-snapshot";
    const documentSuffix = " https://blog.example";
    const generationPrefix = "cms-translation-generation:";
    const shared = documentPrefix + " site locale=routing page=page" + documentSuffix;
    const refreshed = documentPrefix + " site locale=routing html=site-html page=page html-page=single-html" + documentSuffix;
    const varied = shared + "\nopt-in|all.1";
    const localized = JSON.stringify({ locale: "ja-jp", translationGeneration: "previous", body: "localized" });
    const publicSnapshot = JSON.stringify({ body: "shared", locale: "ja-jp" });
    const input = { stateKeys, documentPrefix, documentSuffix, generationPrefix, consentToken: "all.1" };
    const keys = [...stateKeys, shared, varied, refreshed, generationPrefix + "ja-jp", documentPrefix + documentSuffix];
    const read = () => cache.getVersionedDocument!(input);
    try {
      await cache.put(documentPrefix + documentSuffix, publicSnapshot);
      assert.deepEqual(await read(), {
        state: [null, null, null, null, null, null], varied: false,
        value: { snapshot: publicSnapshot, locale: null, generation: null },
      });
      await cache.putMany!([["mode", "opt-in"], ["documents", "site"], ["routing", "routing"], ["path", "page"],
        [shared, publicSnapshot], [varied, localized], [generationPrefix + "ja-jp", "current"]]);
      const state = ["opt-in", "site", "routing", null, "page", null];
      assert.deepEqual(await read(), {
        state, varied: true, value: { snapshot: localized, locale: "ja-jp", generation: "current" },
      });
      assert.deepEqual(await cache.getVersionedDocument!({ ...input, consentToken: "" }), {
        state, varied: false, value: { snapshot: publicSnapshot, locale: null, generation: null },
      });
      await cache.putMany!([["html", "site-html"], ["html-path", "single-html"], [refreshed, publicSnapshot]]);
      assert.deepEqual(await read(), {
        state: ["opt-in", "site", "routing", "site-html", "page", "single-html"], varied: false,
        value: { snapshot: publicSnapshot, locale: null, generation: null },
      });
      await cache.put("path", "updated");
      assert.deepEqual(await read(), {
        state: ["opt-in", "site", "routing", "site-html", "updated", "single-html"], varied: false,
        value: { snapshot: null, locale: null, generation: null },
      });
      await cache.put("path", "legacy generation");
      assert.equal(await read(), undefined);
    } finally {
      await Promise.all(keys.map(key => cache.delete(key)));
    }
  });

  it("reads workers cache batches with native multi-key reads in input order", async () => {
    const batches: string[][] = [];
    const binding = {
      async get(keys: string[]) {
        assert.ok(Array.isArray(keys));
        batches.push(keys);
        return new Map(keys.reverse().map(key => [key, key === "missing" ? null : key]));
      },
      async put() {},
      async delete() {},
    };
    const { openCache: openWorkersCache } = await import("@platform/cache/workers.ts");
    const cache = await openWorkersCache({ SERVICE_CACHE: binding });
    const keys = ["missing", ...Array.from({ length: 23 }, (_, index) => `k${index}`), "k22"];
    assert.deepEqual(await cache.getMany(keys), [null, ...keys.slice(1)]);
    assert.deepEqual(batches.map(batch => batch.length), [20, 4]);
    assert.deepEqual(await cache.getMany([]), []);
  });

  it("reads workers cache keys in order without overlapping batches", async () => {
    let active = 0;
    let peak = 0;
    const binding = {
      async get(key: string | string[]) {
        if (Array.isArray(key)) throw new Error("413 Payload Too Large");
        active += 1;
        peak = Math.max(peak, active);
        await Promise.resolve();
        active -= 1;
        return key === "missing" ? null : key;
      },
      async put() {},
      async delete() {},
    };
    const { openCache: openWorkersCache } = await import("@platform/cache/workers.ts");
    const cache = await openWorkersCache({ SERVICE_CACHE: binding });
    const keys = ["missing", ...Array.from({ length: 24 }, (_, index) => `k${index}`)];
    assert.deepEqual(await cache.getMany(keys), [null, ...keys.slice(1)]);
    assert.equal(peak, 20);
    assert.deepEqual(await cache.getMany([]), []);
  });

  it("reads several file cache keys in order", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-cache-many-"));
    try {
      const cache = await openCache({ CACHE_DIR: directory });
      await cache.put("a", "1");
      await cache.put("b", "2");
      assert.deepEqual(await cache.getMany(["b", "missing", "a", "b"]), ["2", null, "1", "2"]);
      assert.deepEqual(await cache.getMany([]), []);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("deletes one file entry and clears only cache files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-cache-"));
    try {
      const cache = await openCache({ CACHE_DIR: directory });
      await cache.put("demo", "one");
      await cache.put("other", "two");
      assert.deepEqual(
        await runCacheCommand({
          action: "delete",
          deployment: "standalone",
          environment: { CACHE_DIR: directory },
          key: "demo",
        }),
        { key: "demo" },
      );
      assert.equal(await cache.get("demo"), null);
      assert.equal(await cache.get("other"), "two");

      const digest = createHash("sha256").update("other").digest("hex");
      const shard = join(directory, digest.slice(0, 2));
      const temporary = `${digest}.json.${randomUUID()}.tmp`;
      await writeFile(join(shard, temporary), "partial");
      await writeFile(join(shard, "keep.txt"), "keep");
      await writeFile(join(directory, "root.txt"), "root");
      const cleared = await runCacheCommand({
        action: "clear",
        deployment: "standalone",
        environment: { CACHE_DIR: directory },
      });
      assert.deepEqual(cleared, { removed: 2 });
      await assert.rejects(() => readFile(join(shard, temporary), "utf8"));
      assert.equal(await cache.get("other"), null);
      assert.equal(await readFile(join(shard, "keep.txt"), "utf8"), "keep");
      assert.equal(await readFile(join(directory, "root.txt"), "utf8"), "root");
      assert.deepEqual(await clearFileCache(join(directory, "missing")), { removed: 0 });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a newer write when a disk read finishes later", async () => {
    const root = join(tmpdir(), `sitenera-cache-race-${randomUUID()}`);
    const store = new Map<string, string>();
    let releaseRead: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const cache = createFileCache(root, fakeCacheModules(store, async (path) => {
      const value = store.get(path);
      markStarted();
      await gate;
      if (value === undefined) {
        const error = new Error("missing") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      }
      return value;
    }));
    try {
      await cache.put("demo", "old");
      forgetFileCache(resolve(root));
      const pending = cache.get("demo");
      await started;
      const writing = cache.put("demo", "new");
      releaseRead();
      assert.equal(await pending, "old");
      await writing;
      assert.equal(await cache.get("demo"), "new");
    } finally {
      forgetFileCache(resolve(root));
    }
  });

  it("does not resurrect a cache entry cleared while its disk read is in flight", async () => {
    const root = join(tmpdir(), `sitenera-cache-clear-${randomUUID()}`);
    const store = new Map<string, string>();
    let releaseRead: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const cache = createFileCache(root, fakeCacheModules(store, async (path) => {
      const value = store.get(path);
      markStarted();
      await gate;
      if (value === undefined) {
        const error = new Error("missing") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      }
      return value;
    }));
    try {
      await cache.put("demo", "fresh");
      forgetFileCache(resolve(root));
      const pending = cache.get("demo");
      await started;
      forgetFileCache(resolve(root));
      store.clear();
      releaseRead();
      assert.equal(await pending, "fresh");
      assert.equal(await cache.get("demo"), null);
    } finally {
      forgetFileCache(resolve(root));
    }
  });

  it("drops a write that finishes after the cache is cleared", async () => {
    const root = join(tmpdir(), `sitenera-cache-put-${randomUUID()}`);
    const store = new Map<string, string>();
    let releaseWrite: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const cache = createFileCache(root, fakeCacheModules(store, async (path) => {
      const value = store.get(path);
      if (value === undefined) {
        const error = new Error("missing") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      }
      return value;
    }, async (path, data) => {
      markStarted();
      await gate;
      store.set(path, data);
    }));
    try {
      const writing = cache.put("demo", "stale");
      await started;
      forgetFileCache(resolve(root));
      store.clear();
      releaseWrite();
      await writing;
      assert.equal(await cache.get("demo"), null);
      assert.equal([...store.keys()].some((key) => key.endsWith(".json")), false);
    } finally {
      forgetFileCache(resolve(root));
    }
  });

  it("keeps a cache file when a read fails before the bytes are parsed", async () => {
    const root = join(tmpdir(), `sitenera-cache-emfile-${randomUUID()}`);
    const store = new Map<string, string>();
    const cache = createFileCache(root, fakeCacheModules(store, async () => {
      const error = new Error("too many open files") as NodeJS.ErrnoException;
      error.code = "EMFILE";
      throw error;
    }));
    try {
      await cache.put("demo", "value");
      forgetFileCache(resolve(root));
      assert.equal(await cache.get("demo"), null);
      assert.equal([...store.keys()].filter((key) => /^[0-9a-f]{64}\.json$/.test(key.split(/[/\\]/).pop() ?? "")).length, 1);
    } finally {
      forgetFileCache(resolve(root));
    }
  });

  it("re-reads a file cache entry when another writer changes its mtime", async () => {
    const root = join(tmpdir(), `sitenera-cache-mtime-${randomUUID()}`);
    const store = new Map<string, string>();
    const mtimes = new Map<string, number>();
    let clock = 1;
    const touch = (path: string) => {
      clock += 1;
      mtimes.set(path, clock);
    };
    const modules = {
      ...fakeCacheModules(store, async (path) => {
        const value = store.get(path);
        if (value === undefined) {
          const error = new Error("missing") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        return value;
      }),
      async rename(from: string, to: string) {
        const value = store.get(from);
        if (value === undefined) {
          const error = new Error("missing") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        store.set(to, value);
        store.delete(from);
        const mtime = mtimes.get(from);
        mtimes.delete(from);
        if (mtime !== undefined) mtimes.set(to, mtime);
      },
      async writeFile(path: string, data: string) {
        store.set(path, data);
        touch(path);
      },
      async stat(path: string) {
        const mtimeMs = mtimes.get(path);
        if (mtimeMs === undefined) {
          const error = new Error("missing") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        return { mtimeMs };
      },
    };
    const left = createFileCache(root, modules);
    const right = createFileCache(`${root}-other`, {
      ...modules,
      async readFile(path: string) {
        return modules.readFile(path.replace(`${root}-other`, root));
      },
      async stat(path: string) {
        return modules.stat(path.replace(`${root}-other`, root));
      },
    });
    try {
      await left.put("demo", "one");
      assert.equal(await right.get("demo"), "one");
      const path = [...store.keys()].find((key) => /^[0-9a-f]{64}\.json$/.test(key.split(/[/\\]/).pop() ?? ""));
      assert.ok(path);
      const record = JSON.parse(store.get(path) ?? "{}") as { value: string };
      record.value = "two";
      store.set(path, JSON.stringify(record));
      touch(path);
      assert.equal(await left.get("demo"), "two");
      assert.equal(await right.get("demo"), "two");
      store.delete(path);
      mtimes.delete(path);
      assert.equal(await left.get("demo"), null);
      assert.equal(await right.get("demo"), null);
    } finally {
      forgetFileCache(resolve(root));
      forgetFileCache(resolve(`${root}-other`));
    }
  });

  it("does not keep bytes read while the file mtime is still changing", async () => {
    const root = join(tmpdir(), `sitenera-cache-mtime-race-${randomUUID()}`);
    const store = new Map<string, string>();
    const mtimes = new Map<string, number>();
    let clock = 1;
    let racing = false;
    const modules = {
      ...fakeCacheModules(store, async (path) => {
        const value = store.get(path);
        if (value === undefined) {
          const error = new Error("missing") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        if (racing) {
          const record = JSON.parse(value) as { value: string };
          record.value = "new";
          store.set(path, JSON.stringify(record));
          clock += 1;
          mtimes.set(path, clock);
        }
        return value;
      }),
      async rename(from: string, to: string) {
        const value = store.get(from);
        if (value === undefined) {
          const error = new Error("missing") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        store.set(to, value);
        store.delete(from);
        const mtime = mtimes.get(from);
        mtimes.delete(from);
        if (mtime !== undefined) mtimes.set(to, mtime);
      },
      async writeFile(path: string, data: string) {
        store.set(path, data);
        clock += 1;
        mtimes.set(path, clock);
      },
      async stat(path: string) {
        if (racing) {
          clock += 1;
          mtimes.set(path, clock);
        }
        const mtimeMs = mtimes.get(path);
        if (mtimeMs === undefined) {
          const error = new Error("missing") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        return { mtimeMs };
      },
    };
    const cache = createFileCache(root, modules);
    try {
      await cache.put("demo", "old");
      racing = true;
      assert.equal(await cache.get("demo"), "old");
      racing = false;
      assert.equal(await cache.get("demo"), "new");
    } finally {
      forgetFileCache(resolve(root));
    }
  });

  it("re-reads a file cache entry when the size changes but mtimeMs does not", async () => {
    const root = join(tmpdir(), `sitenera-cache-size-${randomUUID()}`);
    const store = new Map<string, string>();
    const mtimes = new Map<string, number>();
    const sizes = new Map<string, number>();
    const modules = {
      ...fakeCacheModules(store, async (path) => {
        const value = store.get(path);
        if (value === undefined) {
          const error = new Error("missing") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        return value;
      }),
      async rename(from: string, to: string) {
        const value = store.get(from);
        if (value === undefined) {
          const error = new Error("missing") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        store.set(to, value);
        store.delete(from);
        const mtime = mtimes.get(from);
        const size = sizes.get(from);
        mtimes.delete(from);
        sizes.delete(from);
        if (mtime !== undefined) mtimes.set(to, mtime);
        if (size !== undefined) sizes.set(to, size);
      },
      async writeFile(path: string, data: string) {
        store.set(path, data);
        mtimes.set(path, 5);
        sizes.set(path, data.length);
      },
      async stat(path: string) {
        const mtimeMs = mtimes.get(path);
        if (mtimeMs === undefined) {
          const error = new Error("missing") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        return { mtimeMs, size: sizes.get(path) ?? 0 };
      },
    };
    const cache = createFileCache(root, modules);
    try {
      await cache.put("demo", "one");
      const path = [...store.keys()].find((key) => /^[0-9a-f]{64}\.json$/.test(key.split(/[/\\]/).pop() ?? ""));
      assert.ok(path);
      const record = JSON.parse(store.get(path) ?? "{}") as { value: string };
      record.value = "two-longer";
      const next = JSON.stringify(record);
      store.set(path, next);
      sizes.set(path, next.length);
      assert.equal(await cache.get("demo"), "two-longer");
    } finally {
      forgetFileCache(resolve(root));
    }
  });

  it("re-reads a file cache entry when mtimeNs changes but mtimeMs does not", async () => {
    const root = join(tmpdir(), `sitenera-cache-ns-${randomUUID()}`);
    const store = new Map<string, string>();
    const mtimes = new Map<string, bigint>();
    const modules = {
      ...fakeCacheModules(store, async (path) => {
        const value = store.get(path);
        if (value === undefined) {
          const error = new Error("missing") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        return value;
      }),
      async rename(from: string, to: string) {
        const value = store.get(from);
        if (value === undefined) {
          const error = new Error("missing") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        store.set(to, value);
        store.delete(from);
        const mtime = mtimes.get(from);
        mtimes.delete(from);
        if (mtime !== undefined) mtimes.set(to, mtime);
      },
      async writeFile(path: string, data: string) {
        store.set(path, data);
        mtimes.set(path, 5n);
      },
      async stat(path: string) {
        const mtimeNs = mtimes.get(path);
        if (mtimeNs === undefined) {
          const error = new Error("missing") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        return { mtimeMs: 5, mtimeNs };
      },
    };
    const cache = createFileCache(root, modules);
    try {
      await cache.put("demo", "one");
      const path = [...store.keys()].find((key) => /^[0-9a-f]{64}\.json$/.test(key.split(/[/\\]/).pop() ?? ""));
      assert.ok(path);
      const record = JSON.parse(store.get(path) ?? "{}") as { value: string };
      record.value = "two";
      store.set(path, JSON.stringify(record));
      mtimes.set(path, 6n);
      assert.equal(await cache.get("demo"), "two");
    } finally {
      forgetFileCache(resolve(root));
    }
  });

  it("removes a cache file whose contents are not json", async () => {
    const root = join(tmpdir(), `sitenera-cache-corrupt-${randomUUID()}`);
    const store = new Map<string, string>();
    const cache = createFileCache(root, fakeCacheModules(store, async () => "not-json"));
    try {
      await cache.put("demo", "value");
      forgetFileCache(resolve(root));
      assert.equal(await cache.get("demo"), null);
      assert.equal([...store.keys()].some((key) => /^[0-9a-f]{64}\.json$/.test(key.split(/[/\\]/).pop() ?? "")), false);
    } finally {
      forgetFileCache(resolve(root));
    }
  });

  it("writes again after the cache directory is cleared", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-cache-rewrite-"));
    try {
      const cache = await openCache({ CACHE_DIR: directory });
      await cache.put("demo", "one");
      await clearFileCache(directory);
      await cache.put("demo", "two");
      assert.equal(await cache.get("demo"), "two");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("deletes an expired file after the memory entry lapses", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-cache-expiry-"));
    try {
      const cache = await openCache({ CACHE_DIR: directory });
      await cache.put("demo", "one", { expirationTtl: 1 });
      assert.equal(await cache.get("demo"), "one");
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      assert.equal(await cache.get("demo"), null);
      const digest = createHash("sha256").update("demo").digest("hex");
      await assert.rejects(() => readFile(join(directory, digest.slice(0, 2), `${digest}.json`), "utf8"));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("removes a linked cache file and rejects a linked shard", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-cache-link-"));
    try {
      const outside = join(directory, "outside.json");
      await writeFile(outside, "secret");
      const digest = "ab".padEnd(64, "0");
      const shard = join(directory, "ab");
      await mkdir(shard);
      await symlink(outside, join(shard, `${digest}.json`));
      assert.deepEqual(await clearFileCache(directory), { removed: 1 });
      assert.equal(await readFile(outside, "utf8"), "secret");

      const linked = join(directory, "linked");
      await mkdir(linked);
      await writeFile(join(linked, "keep.txt"), "keep");
      await symlink(linked, join(directory, "cd"));
      await assert.rejects(() => clearFileCache(directory), /Cache directory entry is a link: cd/);
      assert.equal(await readFile(join(linked, "keep.txt"), "utf8"), "keep");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("clears redis keys for this cache prefix and kv pages", async () => {
    const seen: string[] = [];
    let step = 0;
    const removed = await clearRedisCache(
      {
        async scan(cursor, match, pattern) {
          seen.push(`${cursor} ${match} ${pattern}`);
          step += 1;
          if (step === 1) return ["10", ["sitenera:cache:one"]];
          return [0, ["sitenera:cache:two", "sitenera:cache:three"]];
        },
        async del(...keys) {
          return keys.length === 1 ? 1 : 2;
        },
      },
      "sitenera:cache:",
    );
    assert.deepEqual(removed, { removed: 3 });
    assert.deepEqual(seen, [
      "0 MATCH sitenera:cache:*",
      "10 MATCH sitenera:cache:*",
    ]);
    await assert.rejects(() => clearRedisCache({
      async scan() {
        return ["0", []];
      },
      async del() {
        return 0;
      },
    }, "sitenera:coordination:"), /Cache prefix is invalid/);

    const deleted: string[] = [];
    const kv = {
      async list(options: { cursor?: string; limit: number }) {
        assert.equal(options.limit, 1000);
        if (deleted.length > 0) return { keys: [], list_complete: true };
        if (!options.cursor) {
          return {
            keys: [{ name: "one" }, { name: "two" }, { name: "one" }],
            list_complete: false,
            cursor: "next",
          };
        }
        assert.equal(options.cursor, "next");
        return { keys: [{ name: "three" }], list_complete: true };
      },
      async delete(key: string) {
        deleted.push(key);
      },
    };
    assert.deepEqual(await clearKvCache(kv), { removed: 3 });
    assert.deepEqual(deleted, ["one", "two", "three"]);
    let deletedEarly = false;
    await assert.rejects(
      () => clearKvCache({
        async list() {
          return { keys: [{ name: "one" }], list_complete: false };
        },
        async delete() {
          deletedEarly = true;
        },
      }),
      /did not return a cursor/,
    );
    assert.equal(deletedEarly, false);
    await assert.rejects(() => clearKvCache({}), /SERVICE_CACHE binding is not configured/);
  });

  it("selects the cache backend from the deployment", () => {
    const root = readRepositoryRoot();
    assert.equal(repositoryRootFrom(join(root, "apps/sitenera")), root);
    assert.equal(repositoryRootFrom(join(root, "deploy/standalone/sitenera/server/chunks")), root);
    assert.equal(repositoryRootFrom("/tmp/sitenera-not-a-repo"), undefined);
    assert.deepEqual(cacheBackend("standalone", {}), {
      kind: "file",
      root: resolveRepositoryPath("packages/platform/runtime/cache"),
    });
    assert.deepEqual(cacheBackend("standalone", { CACHE_DIR: "/tmp/cache" }), {
      kind: "file",
      root: "/tmp/cache",
    });
    assert.deepEqual(
      cacheBackend("standalone", { CACHE_REDIS_URL: "redis://127.0.0.1:6379", APP_NAME: "demo" }),
      { kind: "redis", url: "redis://127.0.0.1:6379", prefix: "demo:cache:" },
    );
    assert.equal(redisCachePrefix({}), "sitenera:cache:");
    assert.throws(
      () => cacheBackend("container", {}),
      /CACHE_REDIS_URL is not configured/,
    );
    assert.deepEqual(cacheBackend("workers", {}), { kind: "kv" });
    assert.equal(hasKvNamespaces(`{\n  // "kv_namespaces": []\n}`), false);
    assert.equal(hasKvNamespaces(`{ /* "kv_namespaces": [] */ }`), false);
    assert.equal(hasKvNamespaces(`{ "name": "sitenera" // "kv_namespaces": []\n}`), false);
    assert.equal(
      hasKvNamespaces(`{ "$schema": "https://example.com/schema.json", "kv_namespaces": [] }`),
      true,
    );
    assert.equal(hasKvNamespaces(`{ "kv_namespaces": [] }`), true);
    assert.equal(hasKvNamespaces(`{ "kv_namespaces"\n: [] }`), true);
    assert.equal(hasKvNamespaces(`{ "note": "see \\"kv_namespaces\\": later" }`), false);
  });

  it("deletes a workers key and reports a missing workers binding", async () => {
    const deleted: string[] = [];
    const binding = {
      async get() {
        return null;
      },
      async put() {},
      async delete(key: string) {
        deleted.push(key);
      },
    };
    assert.deepEqual(
      await runCacheCommand({
        action: "delete",
        deployment: "workers",
        environment: { SERVICE_CACHE: binding },
        key: "demo",
      }),
      { key: "demo" },
    );
    assert.deepEqual(deleted, ["demo"]);
    for (const action of ["delete", "clear"] as const) {
      await assert.rejects(() => runCacheCommand({
        action,
        deployment: "workers",
        environment: {},
        ...(action === "delete" ? { key: "demo" } : {}),
      }), /SERVICE_CACHE binding is not configured/);
    }
    const missing = spawnSync(process.execPath, [
      "--import",
      "./apps/sitenera/tests/register-alias.mjs",
      "apps/sitenera/scripts/cache/command.ts",
      "delete",
      "direct:standalone",
    ], { cwd: projectRoot, encoding: "utf8" });
    assert.match(`${missing.stderr}`, /Cache key is required/);
    const extra = spawnSync(process.execPath, [
      "--import",
      "./apps/sitenera/tests/register-alias.mjs",
      "apps/sitenera/scripts/cache/command.ts",
      "clear",
      "direct:standalone",
      "demo",
    ], { cwd: projectRoot, encoding: "utf8" });
    assert.match(`${extra.stderr}`, /Cache clear does not accept a key/);
  });
});

function fakeCacheModules(
  store: Map<string, string>,
  readFile: (path: string) => Promise<string>,
  writeFile?: (path: string, data: string) => Promise<void>,
) {
  return {
    createHash,
    randomUUID,
    async mkdir() {},
    async readFile(path: string) {
      if (path.endsWith("/keys.json") || path.endsWith("\\keys.json")) {
        const value = store.get(path);
        if (value === undefined) {
          const error = new Error("missing") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
        return value;
      }
      return readFile(path);
    },
    async rename(from: string, to: string) {
      const value = store.get(from);
      if (value === undefined) {
        const error = new Error("missing") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      }
      store.set(to, value);
      store.delete(from);
    },
    async rm(path: string) {
      store.delete(path);
    },
    async writeFile(path: string, data: string) {
      if (writeFile) {
        await writeFile(path, data);
        return;
      }
      store.set(path, data);
    },
    dirname,
    join,
    resolve,
  };
}
