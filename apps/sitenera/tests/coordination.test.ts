import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CoordinationDurableObjectCore } from "@platform/coordination/durable-object.ts";
import { createMemoryCoordination } from "@platform/coordination/memory.ts";
import {
  acquireRedisClient,
  redisMultiplexSoftLimit,
  redisPoolLimit,
  releaseRedisClient,
  withRedis,
} from "@platform/cache/redis.ts";
import { readAppName, redisFeatureKey } from "@platform/redis/key.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";

const redisCommands = {
  async get() { return null; },
  async set() { return "OK" as const; },
  async del() { return 0; },
  async scan(): Promise<[string, string[]]> { return ["0", []]; },
  async connect() {},
  on() {}, off() {}, once() {},
};

describe("coordination", () => {
  it("claims a memory resource until it expires", async () => {
    let now = 1_000;
    const coordination = createMemoryCoordination(() => now);
    assert.equal(await coordination.claim("job:daily", 50), true);
    assert.equal(await coordination.claim("job:daily", 50), false);
    now = 1_060;
    assert.equal(await coordination.claim("job:daily", 50), true);
    const diagnostics = await coordination.diagnostics();
    assert.equal(diagnostics.scope, "runtime-instance");
    assert.equal(diagnostics.claimAttempts, 3);
    assert.equal(diagnostics.claimSuccesses, 2);
    assert.equal(diagnostics.claimConflicts, 1);
    assert.equal(diagnostics.expiredTakeovers, 1);
    const names = diagnostics.claims.map((claim) => claim.resourceName);
    assert.deepEqual(names, ["job:daily"]);
    await assert.rejects(() => coordination.claim(" bad", 50), /Invalid coordination resource name/);
    await assert.rejects(() => coordination.claim("job", 0), /Invalid coordination claim TTL/);
  });

  it("uses memory on standalone and redis on container", async () => {
    const standalone = createServiceAppContext({
      environment: { NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const coordination = await standalone.coordination();
    assert.equal(await coordination.claim("standalone", 1_000), true);
    assert.equal(await standalone.coordination(), coordination);

    const container = createServiceAppContext({
      environment: { NODE_ENV: "test" },
      deployment: "container",
      mode: "test",
    });
    await assert.rejects(
      () => container.coordination(),
      /COORDINATION_REDIS_URL is not configured/,
    );
    const invalid = createServiceAppContext({
      environment: {
        COORDINATION_REDIS_URL: "http://127.0.0.1:6379",
        NODE_ENV: "test",
      },
      deployment: "standalone",
      mode: "test",
    });
    await assert.rejects(
      () => invalid.coordination(),
      /COORDINATION_REDIS_URL must be a redis:\/\/ or rediss:\/\/ URL/,
    );
    assert.throws(
      () => createServiceAppContext({
        environment: {
          APP_NAME: "bad name",
          COORDINATION_REDIS_URL: "redis://127.0.0.1:6379",
          NODE_ENV: "test",
        },
        deployment: "container",
        mode: "test",
      }),
      /APP_NAME/,
    );
  });

  it("keeps cache and coordination keys apart on one redis", () => {
    assert.equal(readAppName({}), "sitenera");
    assert.equal(readAppName({ APP_NAME: " site " }), "site");
    assert.equal(readAppName({ APP_NAME: "a".repeat(64) }), "a".repeat(64));
    assert.throws(() => readAppName({ APP_NAME: "bad name" }), /APP_NAME/);
    assert.throws(() => readAppName({ APP_NAME: "sitenera:cache" }), /APP_NAME/);
    assert.throws(() => readAppName({ APP_NAME: "a".repeat(65) }), /APP_NAME/);
    const cacheKey = redisFeatureKey("site", "cache", "coordination:job");
    const claimKey = redisFeatureKey("site", "coordination", "job");
    assert.equal(cacheKey, "site:cache:coordination:job");
    assert.equal(claimKey, "site:coordination:job");
    assert.notEqual(cacheKey, claimKey);
  });

  it("pools redis connections separately for cache and coordination", async () => {
    const url = "redis://unit.test/redis-pool";
    let created = 0;
    let failNext = false;
    let openGate = () => {};
    let gate = Promise.resolve();
    const create = async () => {
      if (failNext) {
        failNext = false;
        await gate;
        throw new Error("redis down");
      }
      created += 1;
      return {
        ...redisCommands,
        status: "ready",
        disconnect(this: {status: string}) {
          this.status = "end";
        },
        stream: {
          ref() {},
          unref() {},
        },
      };
    };
    const cache = await acquireRedisClient("cache", url, create);
    releaseRedisClient("cache", url, cache);
    const reused = await acquireRedisClient("cache", url, create);
    assert.equal(reused, cache);
    assert.equal(created, 1);
    const coordination = await acquireRedisClient("coordination", url, create);
    assert.notEqual(coordination, cache);
    assert.equal(created, 2);

    const leased = [cache, coordination];
    for (let index = leased.length; index < redisPoolLimit; index += 1) {
      leased.push(await acquireRedisClient("cache", url, create));
    }
    let settled = false;
    const waiting = acquireRedisClient("cache", url, create).then((redis) => {
      settled = true;
      return redis;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(settled, false);
    releaseRedisClient("cache", url, cache);
    assert.equal(
      await Promise.race([
        waiting,
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error("redis pool did not lend a connection")), 50);
        }),
      ]),
      cache,
    );
    for (const redis of leased) releaseRedisClient("cache", url, redis);

    const deadUrl = "redis://unit.test/redis-pool-dead";
    const dead = await acquireRedisClient("cache", deadUrl, create);
    releaseRedisClient("cache", deadUrl, dead);
    dead.status = "end";
    const replacement = await acquireRedisClient("cache", deadUrl, create);
    assert.notEqual(replacement, dead);
    releaseRedisClient("cache", deadUrl, replacement);

    const failed = "redis://unit.test/redis-pool-failed";
    for (let index = 0; index < redisPoolLimit; index += 1) {
      await assert.rejects(
        () => acquireRedisClient("cache", failed, async () => {
          throw new Error("redis down");
        }),
        /redis down/,
      );
    }
    const restored = await Promise.race([
      acquireRedisClient("cache", failed, async () => ({
        ...redisCommands,
        status: "ready",
        disconnect(this: {status: string}) {
          this.status = "end";
        },
      })),
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error("redis pool stayed full")), 50);
      }),
    ]);
    releaseRedisClient("cache", failed, restored);

    const blocked = "redis://unit.test/redis-pool-blocked";
    const held = [];
    for (let index = 0; index < redisPoolLimit - 1; index += 1) {
      held.push(await acquireRedisClient("cache", blocked, create));
    }
    gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    failNext = true;
    const failing = acquireRedisClient("cache", blocked, create);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const queued = acquireRedisClient("cache", blocked, create);
    openGate();
    await assert.rejects(failing, /redis down/);
    const resumed = await Promise.race([
      queued,
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error("redis pool left a waiter blocked")), 50);
      }),
    ]);
    assert.notEqual(resumed, held[0]);
    for (const redis of held) releaseRedisClient("cache", blocked, redis);
    releaseRedisClient("cache", blocked, resumed);

    const staleUrl = "redis://unit.test/redis-pool-stale";
    const stale = await acquireRedisClient("cache", staleUrl, create);
    releaseRedisClient("cache", staleUrl, stale);
    stale.status = "reconnecting";
    const fresh = await acquireRedisClient("cache", staleUrl, create);
    assert.notEqual(fresh, stale);
    releaseRedisClient("cache", staleUrl, fresh);

    const scaleUrl = "redis://unit.test/redis-pool-multiplex-scale";
    let scaleCreated = 0;
    const scaleClient = await acquireRedisClient("cache", scaleUrl, async () => {
      scaleCreated += 1;
      return {
        id: scaleCreated,
        ...redisCommands,
        status: "ready",
        async get() {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return "ok";
        },
        async set() {
          return "OK" as const;
        },
        async del() {
          return 1;
        },
        async connect() {},
        disconnect(this: {status: string}) {
          this.status = "end";
        },
        on() {},
        off() {},
        once() {},
      };
    });
    releaseRedisClient("cache", scaleUrl, scaleClient);
    await Promise.all(
      Array.from({ length: redisMultiplexSoftLimit + 2 }, () =>
        withRedis("cache", scaleUrl, (redis) => redis.get("k")),
      ),
    );
    assert.equal(scaleCreated, 2);
  });

  it("claims through a durable object binding", async () => {
    const storage = new Map<string, unknown>();
    let alarm: number | undefined;
    const core = new CoordinationDurableObjectCore({
      storage: {
        async get<T>(key: string) {
          return storage.get(key) as T | undefined;
        },
        async put<T>(key: string, value: T) {
          storage.set(key, value);
        },
        async deleteAll() {
          storage.clear();
          alarm = undefined;
        },
        async setAlarm(time: number | Date) {
          alarm = typeof time === "number" ? time : time.getTime();
        },
      },
    });
    const namespace = {
      idFromName(name: string) {
        return name;
      },
      get(id: unknown) {
        return {
          async fetch(_input: RequestInfo | URL, init?: RequestInit) {
            return core.fetch(new Request("https://coordination.internal/claim", init));
          },
        };
      },
    };
    const missing = createServiceAppContext({
      environment: { NODE_ENV: "test" },
      deployment: "workers",
      mode: "test",
    });
    await assert.rejects(() => missing.coordination(), /COORDINATION binding is not configured/);

    const app = createServiceAppContext({
      environment: { COORDINATION: namespace, NODE_ENV: "test" },
      deployment: "workers",
      mode: "test",
    });
    const coordination = await app.coordination();
    assert.equal(await coordination.claim("cms-mutation:1", 30_000), true);
    assert.equal(await coordination.claim("cms-mutation:1", 30_000), false);
    assert.equal(typeof alarm, "number");
    await core.alarm();
    assert.equal(storage.has("claim.expiresAt"), true);
    storage.set("claim.expiresAt", Date.now() - 1);
    await core.alarm();
    assert.equal(storage.size, 0);
  });

  it("keeps the most recent claims in diagnostics", async () => {
    let now = 0;
    const coordination = createMemoryCoordination(() => now);
    await coordination.claim("first", 5);
    now = 5;
    for (let index = 0; index < 500; index += 1) {
      await coordination.claim(`n${index}`, 5);
      now += 5;
    }
    await coordination.claim("first", 5);
    const names = (await coordination.diagnostics()).claims.map((claim) => claim.resourceName);
    assert.equal(names.length, 500);
    assert.equal(names.at(-1), "first");
    assert.equal(names.includes("n0"), false);
  });

  it("lets one overlapping durable object claim win", async () => {
    const storage = new Map<string, unknown>();
    let gets = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const core = new CoordinationDurableObjectCore({
      storage: {
        async get<T>(key: string) {
          gets += 1;
          if (gets === 1) await gate;
          return storage.get(key) as T | undefined;
        },
        async put<T>(key: string, value: T) {
          storage.set(key, value);
        },
        async deleteAll() {
          storage.clear();
        },
        async setAlarm() {},
      },
    });
    const first = core.fetch(claimRequest());
    for (let attempt = 0; gets === 0 && attempt < 20; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    assert.equal(gets, 1);
    const second = core.fetch(claimRequest());
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(gets, 1);
    release();
    const claimed = await Promise.all(
      (await Promise.all([first, second])).map(
        async (response) => ((await response.json()) as { claimed: boolean }).claimed,
      ),
    );
    assert.deepEqual(claimed.sort(), [false, true]);
  });

  it("claims again after a durable object storage failure", async () => {
    const storage = new Map<string, unknown>();
    let fail = true;
    const core = new CoordinationDurableObjectCore({
      storage: {
        async get<T>(key: string) {
          if (fail) throw new Error("storage down");
          return storage.get(key) as T | undefined;
        },
        async put<T>(key: string, value: T) {
          storage.set(key, value);
        },
        async deleteAll() {
          storage.clear();
        },
        async setAlarm() {},
      },
    });
    await assert.rejects(() => core.fetch(claimRequest()), /storage down/);
    fail = false;
    const response = await core.fetch(claimRequest());
    assert.equal(((await response.json()) as { claimed: boolean }).claimed, true);
  });
});

function claimRequest() {
  return new Request("https://coordination.internal/claim", {
    method: "POST",
    body: JSON.stringify({ ttlMs: 30_000 }),
  });
}
