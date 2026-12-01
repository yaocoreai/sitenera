import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  createServiceGateway,
  handleServiceRequest,
  toServiceRequest,
} from "@sitenera/service/gateway.ts";
import { readRepositoryRoot } from "@platform/environment/repository.ts";
import { readServiceHost } from "@platform/service/host.ts";
import {
  createServiceAppContext,
  resolveServiceAppContext,
} from "@sitenera/service/scope.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import { requestQueryMemo } from "@platform/service/query-memo.ts";
import { readPublicPage, setThemeRequestRuntime } from "@platform/theme/call.ts";
import { appCapabilities } from "@service/app/capabilities.ts";
import {
  createAppContext,
  type AppContext,
  type Cache,
  type Database,
} from "@service/common/app/context.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { createBot } from "@service/common/bot/capability.ts";
import {
  defineCapabilities,
  defineCapability,
} from "@service/common/capability/index.ts";
import { stampConnectionIp } from "@service/common/geo/connection.ts";
import { createGeoService } from "@service/common/geo/service.ts";
import type { BinaryBody } from "@service/common/route/controller.ts";
import { defineRoute } from "@service/common/route/definition.ts";
import { defineRouteMate } from "@service/common/route/mate.ts";
import {
  defineRouteMiddleware,
  defineRouteMiddlewares,
  defineRouteScopeMiddlewares,
} from "@service/common/route/middleware.ts";
import {
  defineRouteModule,
  defineRouteModules,
} from "@service/common/route/module.ts";
import { defineValidator } from "@service/common/route/validator.ts";

const echoValidator = defineValidator((s) => ({
  query: s.object({
    id: s.single(s.string()).optional(),
    tag: s.many(s.string()).optional(),
    empty: s.single(s.string()).optional(),
  }),
  body: s.object({
    name: s.string().min(1),
  }),
  form: s.object({
    title: s.single(s.string()),
    tags: s.many(s.string()).optional(),
  }),
  files: s
    .files({
      contentTypes: ["image/png", "text/*"],
      maxBytes: 16,
      maxCount: 2,
    })
    .optional(),
}));

const mark = defineRouteMiddleware("mark", async (ctx, next) => {
  ctx.header("x-marked", "1");
  return next();
});

const stamp = defineRouteMiddleware(async (ctx, next) => {
  const result = await next();
  if (result.type !== "json" || !result.data || typeof result.data !== "object") {
    return result;
  }
  return ctx.json({ ...(result.data as Record<string, unknown>), outer: true }, result.status);
});

const stop = defineRouteMiddleware(async (ctx) => ctx.empty(204));

const echo = defineRoute("GET public.echo.get", {
  mates: [
    defineRouteMate({ flagged: true }),
    defineRouteMate({ auth: "user" }),
    defineRouteMate(async (ctx) => ({
      from: ctx.mate.auth,
      demoSeen: ctx.mate.demo ?? null,
    })),
    defineRouteMate({ demo: true }),
  ],
  middlewares: ["mark", defineRouteMiddleware(async (_ctx, next) => next())],
  async handler(ctx) {
    const query = ctx.parse(echoValidator.query, ctx.query, "query");
    ctx.header("vary", "Accept-Language");
    return ctx.json({
      id: query.id ?? null,
      tags: query.tag ?? [],
      rawEmpty: ctx.query.empty ?? null,
      method: ctx.method,
      auth: ctx.mate.auth,
      authSeen: ctx.mate.authSeen,
      from: ctx.mate.from,
      demo: ctx.mate.demo,
      demoSeen: ctx.mate.demoSeen,
      seen: ctx.mate.seen,
      flagged: ctx.mate.flagged,
      transport: ctx.transport,
    });
  },
});

const createEcho = defineRoute("POST public.echo.post", {
  async handler(ctx) {
    const body = ctx.parse(echoValidator.body, ctx.body, "body");
    return ctx.json({ name: body.name, method: ctx.method }, 201);
  },
});

const rawWebhook = defineRoute("POST public.echo.webhook", {
  rawBody: true,
  handler(ctx) {
    return ctx.json({ bytes: [...(ctx.rawBody ?? [])], body: ctx.body ?? null });
  },
});

const anyEcho = defineRoute("ANY public.echo.any", {
  async handler(ctx) {
    return ctx.json({
      fallback: true,
      method: ctx.method,
      body: ctx.body ?? null,
    });
  },
});

const userEcho = defineRoute("GET user.echo.get", {
  async handler(ctx) {
    const query = ctx.parse(echoValidator.query, ctx.query, "query");
    return ctx.json({ id: query.id ?? null, audience: ctx.mate.audience });
  },
});

const listEcho = defineRoute("GET user.echo.list", {
  async handler(ctx) {
    return ctx.json({ list: true, path: ctx.mate.path });
  },
});

const rawFile = defineRoute("GET public.files.raw", {
  handler(ctx) {
    return ctx.file(new TextEncoder().encode("raw-bytes"), {
      contentType: "application/octet-stream",
      filename: "\u6837\u672c.bin",
      cache: {
        browserTtlSeconds: 60,
        sharedTtlSeconds: 300,
        staleWhileRevalidateSeconds: 60,
        surrogateKeys: ["cms:site:1"],
      },
    });
  },
});

const uploadFiles = defineRoute("POST public.files.post", {
  async handler(ctx) {
    const form = ctx.parse(echoValidator.form, ctx.body, "body");
    const files = ctx.parse(echoValidator.files, ctx.files, "files");
    return ctx.json({
      title: form.title,
      tags: form.tags ?? [],
      files: (files ?? []).map((item) => ({
        field: item.field,
        size: item.bytes.byteLength,
        contentType: item.contentType,
        ...(item.filename ? { filename: item.filename } : {}),
      })),
    });
  },
});

const adminFiles = defineRoute("GET admin.files.get", {
  async handler(ctx) {
    return ctx.json({ ok: true, audience: ctx.mate.audience });
  },
});

const readNote = defineRoute("POST public.note.post", {
  async handler(ctx) {
    return ctx.text(`echo:${String(ctx.body ?? "")}`);
  },
});

const readForm = defineRoute("POST public.note.form", {
  async handler(ctx) {
    const form = ctx.parse(echoValidator.form, ctx.body, "body");
    return ctx.json({ title: form.title, tags: form.tags ?? [] });
  },
});

const readStream = defineRoute("POST public.note.stream", {
  async handler(ctx) {
    const binary = ctx.body as BinaryBody | undefined;
    const bytes = binary?.body
      ? new Uint8Array(await new Response(binary.body).arrayBuffer())
      : new Uint8Array();
    return ctx.text(`${binary?.contentType ?? "none"}:${new TextDecoder().decode(bytes)}`);
  },
});

const stopped = defineRoute("GET public.note.get", {
  middlewares: [stop],
  async handler(ctx) {
    return ctx.json({ reached: true });
  },
});

const feed = defineRoute("GET public.note.feed", {
  handler(ctx) {
    return ctx.stream(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("event: ping\n\n"));
          controller.close();
        },
      }),
      "text/event-stream",
    );
  },
});

const speak = defineRoute("POST public.note.speak", {
  handler(ctx) {
    return ctx.ndjson(
      (async function* () {
        yield { type: "delta" as const, delta: "hello" };
      })(),
    );
  },
});

const speakFailed = defineRoute("POST public.note.fail", {
  handler(ctx) {
    return ctx.ndjson(
      (async function* () {
        yield { type: "delta" as const, delta: "x" };
        throw new Error("provider secret");
      })(),
    );
  },
});

const cookieRoute = defineRoute("POST public.note.cookie", {
  handler(ctx) {
    const incoming = ctx.cookie.get("session");
    ctx.cookie.set("session", "v1");
    ctx.cookie.set("session", "v2", { maxAge: 120, httpOnly: false });
    ctx.cookie.set("theme", "dark");
    ctx.cookie.clear("legacy");
    if (ctx.query.fail?.[0] === "1") {
      ctx.header("x-failed-stage", "auth");
      ctx.fail(401, "unauthenticated", "Session expired");
    }
    return ctx.json({ incoming: incoming ?? null });
  },
});

const clientRoute = defineRoute("GET public.echo.client", {
  async handler(ctx) {
    const [geo, bot] = await Promise.all([ctx.app.geo(), ctx.app.bot()]);
    return ctx.json({
      geo: await geo.resolve(ctx),
      bot: bot.resolve(ctx),
    });
  },
});

const redirectRoute = defineRoute("GET public.note.jump", {
  handler(ctx) {
    const target = ctx.query.to?.[0] ?? "/target";
    return ctx.redirect(302, target);
  },
});

const application = defineServiceApplication({
  modules: defineRouteModules([
    defineRouteModule("echo", {
      mates: [
        defineRouteMate({ auth: "public" }),
        defineRouteMate(async (ctx) => ({
          seen: ctx.query.id?.[0] ?? "",
          authSeen: ctx.mate.auth,
        })),
      ],
      middlewares: [stamp],
      routes: [echo, createEcho, rawWebhook, anyEcho, userEcho, listEcho, clientRoute],
    }),
    defineRouteModule("files", {
      routes: [rawFile, uploadFiles, adminFiles],
    }),
    defineRouteModule("note", {
      routes: [
        stopped,
        readNote,
        readForm,
        readStream,
        feed,
        speak,
        speakFailed,
        cookieRoute,
        redirectRoute,
      ],
    }),
  ]),
  middleware: defineRouteMiddlewares([mark]),
});

function parseNdjson(value: string) {
  return value
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { type: string; code?: string; delta?: string });
}

function testApp(
  allowedOrigins: readonly string[] = [],
  appKey?: string,
  mode: "development" | "production" | "test" = "test",
): AppContext {
  return createAppContext({
    platform: { deployment: "standalone", mode },
    configuration: { allowedOrigins },
    secrets: appKey ? { appKey } : {},
    capabilities: appCapabilities,
  });
}

async function gateway(app = testApp(["https://admin.example"])) {
  return createServiceGateway(await openServiceRuntime(application, app));
}

describe("service context, capabilities, and http", () => {
  it("carries the visitor query memo and service failure across distinct server bundles", async () => {
    const query = new URL("../../../packages/platform/service/query-memo.ts?node-service", import.meta.url);
    const failure = new URL("../../../packages/platform/http/failure.ts?node-service", import.meta.url);
    const { readQueryMemo }: typeof import("@platform/service/query-memo.ts") = await import(query.href);
    const { ServiceFailure: NodeServiceFailure }: typeof import("@platform/http/failure.ts") = await import(failure.href);
    const locals = {};
    const memo = requestQueryMemo(locals);
    setThemeRequestRuntime(locals, {
      async handle() {
        assert.equal(readQueryMemo(), memo);
        throw new NodeServiceFailure({ status: 429, code: "site_busy", message: "Site is busy" });
      },
    });
    const result = await readPublicPage(locals, { host: "example.test", path: "/", origin: "https://example.test", search: "" });
    assert.ok(result instanceof Response);
    assert.equal(result.status, 429);
    assert.equal((await result.json()).error.code, "site_busy");
    assert.equal(readQueryMemo(), undefined);
  });

  it("resolves the registered service context after reloading the platform port", async () => {
    const moduleUrl = new URL("../../../packages/platform/service/context-port.ts?reload", import.meta.url);
    const reloadedPort = await import(moduleUrl.href);
    const host = readServiceHost(undefined);

    assert.strictEqual(reloadedPort.resolveServiceAppContext(host), resolveServiceAppContext(host));
  });

  it("delivers bounded raw webhook bytes without parsing and requires them for direct calls", async () => {
    const fetch = await gateway();
    const bytes = new Uint8Array([0xff, 0x7b, 0x20, 0x7d]);
    const response = await fetch(new Request("http://service.example/public/echo/webhook", {
      method: "POST", headers: { "content-type": "application/json" }, body: bytes,
    }));
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data.bytes, [...bytes]);
    const runtime = await openServiceRuntime(application, testApp());
    await assert.rejects(() => runtime.call("POST public.echo.webhook"), /Raw body is required/);
    await assert.rejects(() => runtime.call("POST public.echo.webhook", { rawBody: bytes, body: {} }), /Parsed body/);
    await assert.rejects(() => runtime.call("POST public.echo.post", { rawBody: bytes }), /Raw body is not accepted/);
    await assert.rejects(() => runtime.call("POST public.echo.webhook", { rawBody: new Uint8Array(1024 * 1024 + 1) }), (error: unknown) => error instanceof ServiceFailure && error.status === 413);
    const result = await runtime.call("POST public.echo.webhook", { rawBody: bytes });
    assert.equal(result.result.type, "json");
    if (result.result.type === "json") assert.deepEqual((result.result.data as { bytes: number[] }).bytes, [...bytes]);
    const oversized = await fetch(new Request("http://service.example/public/echo/webhook", {
      method: "POST", body: new Uint8Array(1024 * 1024 + 1),
    }));
    assert.equal(oversized.status, 413);
    let chunksRead = 0;
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { chunksRead += 1; controller.enqueue(new Uint8Array(600 * 1024)); },
      cancel() { canceled = true; return Promise.reject(new Error("upstream cancellation failed")); },
    });
    const streamed = await fetch(new Request("http://service.example/public/echo/webhook", {
      method: "POST", body: stream, duplex: "half",
    } as RequestInit & { duplex: "half" }));
    assert.equal(streamed.status, 413);
    assert.equal(canceled, true);
    assert.ok(chunksRead <= 3);
    const stalled = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(600 * 1024)); },
      cancel() { return new Promise<void>(() => {}); },
    });
    const stalledResponse = await Promise.race([
      fetch(new Request("http://service.example/public/echo/webhook", { method: "POST", body: stalled, duplex: "half" } as RequestInit & { duplex: "half" })),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("oversized response stalled")), 1000)),
    ]);
    assert.equal(stalledResponse.status, 413);
  });
  it("merges module mates before route mates, runs middlewares, deduplicates Vary, and wraps JSON envelope", async () => {
    const fetch = await gateway();
    const response = await fetch(
      new Request("http://service.example/public/echo/get?id=widget&tag=a&tag=b&empty=", {
        headers: {
          origin: "https://admin.example",
          "x-request-id": "req-echo-1",
        },
      }),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-request-id"), "req-echo-1");
    assert.equal(response.headers.get("x-marked"), "1");
    assert.equal(response.headers.get("vary"), "Origin, Accept-Language");
    assert.deepEqual(await response.json(), {
      data: {
        id: "widget",
        tags: ["a", "b"],
        rawEmpty: [""],
        method: "GET",
        auth: "user",
        authSeen: "public",
        from: "user",
        demo: true,
        demoSeen: null,
        seen: "widget",
        flagged: true,
        transport: "http",
        outer: true,
      },
      error: null,
      meta: { requestId: "req-echo-1" },
    });
  });

  it("prioritizes concrete methods over ANY, routes HEAD to GET or ANY, and keeps OPTIONS 204", async () => {
    const fetch = await gateway();

    const created = await fetch(
      new Request("http://service.example/public/echo/post", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "widget" }),
      }),
    );
    assert.equal(created.status, 201);
    const createdBody = await created.json();
    assert.deepEqual(createdBody.data, { name: "widget", method: "POST", outer: true });
    assert.equal(createdBody.error, null);

    const fallbackDelete = await fetch(
      new Request("http://service.example/public/echo/any", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "cleanup" }),
      }),
    );
    assert.equal(fallbackDelete.status, 200);
    assert.deepEqual((await fallbackDelete.json()).data, {
      fallback: true,
      method: "DELETE",
      body: { reason: "cleanup" },
      outer: true,
    });

    const head = await fetch(
      new Request("http://service.example/public/echo/get?id=widget", { method: "HEAD" }),
    );
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");

    const options = await fetch(
      new Request("http://service.example/public/echo/any", {
        method: "OPTIONS",
        headers: { origin: "https://admin.example" },
      }),
    );
    assert.equal(options.status, 204);
    assert.equal(options.headers.get("access-control-allow-origin"), "https://admin.example");
    assert.equal(options.headers.get("access-control-allow-credentials"), "true");
    assert.equal(
      options.headers.get("allow"),
      "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
    );

    const anyOnlyApp = defineServiceApplication({
      modules: defineRouteModules([
        defineRouteModule("hook", {
          routes: [
            defineRoute("ANY public.hook.any", {
              handler: (ctx) => ctx.json({ method: ctx.method }),
            }),
          ],
        }),
      ]),
    });
    const anyOnlyFetch = createServiceGateway(
      await openServiceRuntime(anyOnlyApp, testApp()),
    );
    const headOnAny = await anyOnlyFetch(
      new Request("http://service.example/public/hook/any", { method: "HEAD" }),
    );
    assert.equal(headOnAny.status, 200);
    assert.equal(await headOnAny.text(), "");

    const shared = defineServiceApplication({
      modules: defineRouteModules([
        defineRouteModule("item", {
          routes: [
            defineRoute("GET public.item.get", {
              handler: (ctx) => ctx.json({ method: ctx.method, path: ctx.mate.path }),
            }),
            defineRoute("DELETE public.item.get", {
              handler: (ctx) => ctx.json({ method: ctx.method, path: ctx.mate.path }),
            }),
            defineRoute("ANY public.item.get", {
              handler: (ctx) => ctx.json({ method: ctx.method, fallback: true }),
            }),
          ],
        }),
      ]),
    });
    const sharedRuntime = await openServiceRuntime(shared, testApp());
    const sharedFetch = createServiceGateway(sharedRuntime);
    const sharedGet = await sharedFetch(new Request("http://service.example/public/item/get"));
    assert.deepEqual((await sharedGet.json()).data, { method: "GET", path: "/public/item/get" });
    const sharedDelete = await sharedFetch(
      new Request("http://service.example/public/item/get", { method: "DELETE" }),
    );
    assert.deepEqual((await sharedDelete.json()).data, { method: "DELETE", path: "/public/item/get" });
    const sharedPatch = await sharedFetch(
      new Request("http://service.example/public/item/get", { method: "PATCH" }),
    );
    assert.deepEqual((await sharedPatch.json()).data, { method: "PATCH", fallback: true });
    const calledDelete = await sharedRuntime.call("DELETE public.item.get");
    assert.equal(calledDelete.result.type, "json");
    if (calledDelete.result.type === "json") {
      assert.deepEqual(calledDelete.result.data, { method: "DELETE", path: "/public/item/get" });
    }
    await assert.rejects(
      () => sharedRuntime.call("PATCH public.item.get"),
      (error: unknown) => {
        assert.ok(error instanceof ServiceFailure);
        assert.equal(error.status, 405);
        assert.equal(error.code, "method_not_allowed");
        assert.deepEqual(error.details, { allow: "GET, DELETE, ANY" });
        return true;
      },
    );
  });

  it("loads only the requested route module on demand and caches its Promise on app", async () => {
    let echoLoads = 0;
    let slowLoads = 0;
    let shouldFailLoad = true;

    const lazyApp = defineServiceApplication({
      modules: defineRouteModules([
        defineRouteModule("echo", async () => {
          echoLoads += 1;
          if (shouldFailLoad) {
            throw new Error("transient import failure");
          }
          return defineRouteModule("echo", {
            routes: [
              defineRoute("GET public.echo.get", {
                handler: (ctx) => ctx.json({ loaded: echoLoads, id: ctx.query.id?.[0] ?? null }),
              }),
            ],
          });
        }),
        defineRouteModule("unused", async () => {
          slowLoads += 1;
          return defineRouteModule("unused", {
            routes: [
              defineRoute("GET public.unused.get", {
                handler: (ctx) => ctx.json({ ok: true }),
              }),
            ],
          });
        }),
      ]),
    });

    const app = testApp();
    const runtime = await openServiceRuntime(lazyApp, app);
    const fetch = createServiceGateway(runtime);

    const notFound = await fetch(new Request("http://service.example/public/missing"));
    assert.equal(notFound.status, 404);
    assert.equal(echoLoads, 0);
    assert.equal(slowLoads, 0);

    const bare = await fetch(new Request("http://service.example/public/echo"));
    assert.equal(bare.status, 404);
    assert.equal((await bare.json()).error.code, "route_not_found");
    assert.equal(echoLoads, 0);

    const firstAttempt = await fetch(new Request("http://service.example/public/echo/get"));
    assert.equal(firstAttempt.status, 500);
    assert.equal(echoLoads, 1);

    shouldFailLoad = false;
    const [res1, res2] = await Promise.all([
      fetch(new Request("http://service.example/public/echo/get?id=1")),
      fetch(new Request("http://service.example/public/echo/get?id=2")),
    ]);
    assert.equal(res1.status, 200);
    assert.equal(res2.status, 200);
    assert.equal(echoLoads, 2);
    assert.equal(slowLoads, 0);
  });

  it("loads the longest module prefix that leaves exactly one action segment", async () => {
    const loads: string[] = [];
    const nested = defineServiceApplication({
      modules: defineRouteModules([
        defineRouteModule("cms", async () => {
          loads.push("cms");
          return defineRouteModule("cms", {
            routes: [
              defineRoute("GET public.cms.get", {
                handler: (ctx) => ctx.json({ module: ctx.mate.module }),
              }),
              defineRoute("GET public.cms.legacy", {
                handler: (ctx) => ctx.json({ module: ctx.mate.module, action: ctx.mate.action }),
              }),
              defineRoute("GET public.cms.site", {
                handler: (ctx) => ctx.json({ module: ctx.mate.module, action: ctx.mate.action }),
              }),
            ],
          });
        }),
        defineRouteModule("cms.site", async () => {
          loads.push("cms.site");
          return defineRouteModule("cms.site", {
            routes: [
              defineRoute("GET public.cms.site.get", {
                handler: (ctx) => ctx.json({ module: ctx.mate.module, path: ctx.mate.path }),
              }),
              defineRoute("POST public.cms.site.publish", {
                handler: (ctx) => ctx.json({ module: ctx.mate.module, path: ctx.mate.path }),
              }),
            ],
          });
        }),
        defineRouteModule("cms.asset", async () => {
          loads.push("cms.asset");
          return defineRouteModule("cms.asset", {
            routes: [
              defineRoute("GET public.cms.asset.get", {
                handler: (ctx) => ctx.json({ module: ctx.mate.module }),
              }),
            ],
          });
        }),
      ]),
    });
    const runtime = await openServiceRuntime(nested, testApp());
    const fetch = createServiceGateway(runtime);

    const site = await fetch(new Request("http://service.example/public/cms/site/get"));
    assert.equal(site.status, 200);
    assert.deepEqual((await site.json()).data, {
      module: "cms.site",
      path: "/public/cms/site/get",
    });
    assert.deepEqual(loads, ["cms.site"]);

    const published = await fetch(
      new Request("http://service.example/public/cms/site/publish", { method: "POST" }),
    );
    assert.equal(published.status, 200);
    assert.deepEqual((await published.json()).data, {
      module: "cms.site",
      path: "/public/cms/site/publish",
    });
    assert.deepEqual(loads, ["cms.site"]);

    const parentAction = await fetch(new Request("http://service.example/public/cms/site"));
    assert.equal(parentAction.status, 200);
    assert.deepEqual((await parentAction.json()).data, { module: "cms", action: "site" });
    assert.deepEqual(loads, ["cms.site", "cms"]);

    const parent = await fetch(new Request("http://service.example/public/cms/get"));
    assert.equal(parent.status, 200);
    assert.deepEqual((await parent.json()).data, { module: "cms" });
    assert.deepEqual(loads, ["cms.site", "cms"]);

    const legacy = await fetch(new Request("http://service.example/public/cms/legacy"));
    assert.equal(legacy.status, 200);
    assert.deepEqual((await legacy.json()).data, { module: "cms", action: "legacy" });
    assert.deepEqual(loads, ["cms.site", "cms"]);

    const named = await runtime.call("GET public.cms.site");
    assert.equal(named.result.type, "json");
    if (named.result.type === "json") {
      assert.deepEqual(named.result.data, { module: "cms", action: "site" });
    }
    assert.deepEqual(loads, ["cms.site", "cms"]);

    const asset = await runtime.call("GET public.cms.asset.get");
    assert.equal(asset.result.type, "json");
    if (asset.result.type === "json") {
      assert.deepEqual(asset.result.data, { module: "cms.asset" });
    }
    assert.deepEqual(loads, ["cms.site", "cms", "cms.asset"]);

    const tooDeep = await fetch(new Request("http://service.example/public/cms/missing/get"));
    assert.equal(tooDeep.status, 404);
    assert.equal((await tooDeep.json()).error.code, "route_not_found");
    const oddSegment = await fetch(new Request("http://service.example/public/cms/Site"));
    assert.equal(oddSegment.status, 404);
    assert.equal((await oddSegment.json()).error.code, "route_not_found");
    await assert.rejects(
      () => runtime.call("GET public.cms.missing.get"),
      (error: unknown) => {
        assert.ok(error instanceof ServiceFailure);
        assert.equal(error.status, 404);
        assert.equal(error.code, "route_not_found");
        return true;
      },
    );
    assert.deepEqual(loads, ["cms.site", "cms", "cms.asset"]);

    assert.throws(
      () => defineRouteModule("cms.", { routes: [defineRoute("GET public.cms.get", { handler: (ctx) => ctx.json(null) })] }),
      /Invalid route module/,
    );
    assert.throws(
      () =>
        defineRouteModule("cms.site", {
          routes: [defineRoute("GET public.cms.get", { handler: (ctx) => ctx.json(null) })],
        }),
      /outside its module/,
    );
  });

  it("matches hyphenated and dotted module keys as separate modules", async () => {
    const loads: string[] = [];
    const nested = defineServiceApplication({
      modules: defineRouteModules([
        defineRouteModule("cms-site", async () => {
          loads.push("cms-site");
          return defineRouteModule("cms-site", {
            routes: [
              defineRoute("GET public.cms-site.get", {
                handler: (ctx) => ctx.json({ module: ctx.mate.module, path: ctx.mate.path }),
              }),
            ],
          });
        }),
        defineRouteModule("cms.site", async () => {
          loads.push("cms.site");
          return defineRouteModule("cms.site", {
            routes: [
              defineRoute("GET public.cms.site.get", {
                handler: (ctx) => ctx.json({ module: ctx.mate.module, path: ctx.mate.path }),
              }),
            ],
          });
        }),
      ]),
    });
    const runtime = await openServiceRuntime(nested, testApp());
    const fetch = createServiceGateway(runtime);

    const hyphen = await fetch(new Request("http://service.example/public/cms-site/get"));
    assert.equal(hyphen.status, 200);
    assert.deepEqual((await hyphen.json()).data, { module: "cms-site", path: "/public/cms-site/get" });
    assert.deepEqual(loads, ["cms-site"]);

    const dotted = await fetch(new Request("http://service.example/public/cms/site/get"));
    assert.equal(dotted.status, 200);
    assert.deepEqual((await dotted.json()).data, { module: "cms.site", path: "/public/cms/site/get" });
    assert.deepEqual(loads, ["cms-site", "cms.site"]);

    const hyphenCall = await runtime.call("GET public.cms-site.get");
    const dottedCall = await runtime.call("GET public.cms.site.get");
    assert.equal(hyphenCall.result.type, "json");
    assert.equal(dottedCall.result.type, "json");
    if (hyphenCall.result.type === "json" && dottedCall.result.type === "json") {
      assert.deepEqual(hyphenCall.result.data, { module: "cms-site", path: "/public/cms-site/get" });
      assert.deepEqual(dottedCall.result.data, { module: "cms.site", path: "/public/cms/site/get" });
    }
    assert.deepEqual(loads, ["cms-site", "cms.site"]);
  });

  it("mounts capabilities dynamically on app, resolves await chains lazily, and detects cycles", async () => {
    const order: string[] = [];
    let failDbOnce = true;

    const fakeDb: Database = {
      prepare() {
        throw new Error("not used");
      },
      async batch() {
        return [];
      },
    };
    const fakeCache: Cache = {
      async get() {
        return null;
      },
      async put() {},
      async delete() {},
      async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
      async list() {
        return [];
      },
    };

    const capabilities = defineCapabilities([
      defineCapability("cache", async () => {
        order.push("cache:load");
        return fakeCache;
      }),
      defineCapability("config", async (app: Pick<AppContext, "database" | "cache">) => {
        order.push("config:start");
        const [db, cache] = await Promise.all([
          app.database(),
          app.cache(),
        ]);
        order.push("config:ready");
        return { db, cache, prefix: "cms" };
      }),
      defineCapability("content", async (app) => {
        order.push("content:start");
        const config = await (app as unknown as { config(): Promise<{ prefix: string }> }).config();
        order.push("content:ready");
        return { namespace: `${config.prefix}:content` };
      }),
    ]);

    const app = createAppContext({
      platform: { deployment: "standalone", mode: "test" },
      configuration: { allowedOrigins: [] },
      database: async () => {
        order.push("db:load");
        if (failDbOnce) {
          failDbOnce = false;
          throw new Error("db connection failed");
        }
        return fakeDb;
      },
      capabilities,
    });

    assert.equal(order.length, 0);
    await assert.rejects(() => app.content(), /db connection failed/);
    assert.equal(order.includes("db:load"), true);

    const [content1, content2] = await Promise.all([app.content(), app.content()]);
    assert.deepEqual(content1, { namespace: "cms:content" });
    assert.equal(content1, content2);
    assert.equal(order.filter((step) => step === "config:ready").length, 1);

    const cyclic = createAppContext({
      platform: { deployment: "standalone", mode: "test" },
      configuration: { allowedOrigins: [] },
      capabilities: defineCapabilities([
        defineCapability("alpha", async (scoped) => {
          return (scoped as unknown as { beta(): Promise<unknown> }).beta();
        }),
        defineCapability("beta", async (scoped) => {
          return (scoped as unknown as { alpha(): Promise<unknown> }).alpha();
        }),
      ]),
    });
    await assert.rejects(() => cyclic.alpha(), /Circular capability dependency: alpha -> beta -> alpha/);

    assert.throws(
      () => defineCapability("databases", () => ({})),
      /Reserved capability name/,
    );
    assert.throws(
      () =>
        defineCapabilities([
          defineCapability("dup", () => ({ a: 1 })),
          defineCapability("dup", () => ({ a: 2 })),
        ]),
      /Duplicate capability/,
    );
  });

  it("parses urlencoded, multipart files, text, and binary streams, and enforces UTF-8 and size limits", async () => {
    const fetch = await gateway();

    const formResponse = await fetch(
      new Request("http://service.example/public/note/form", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
        body: "title=hello&tags=one&tags=two",
      }),
    );
    assert.equal(formResponse.status, 200);
    assert.deepEqual((await formResponse.json()).data, {
      title: "hello",
      tags: ["one", "two"],
    });

    const boundary = "----SiteneraBoundary";
    const multipartPayload = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="title"',
      "",
      "release",
      `--${boundary}`,
      'Content-Disposition: form-data; name="tags"',
      "",
      "v1",
      `--${boundary}`,
      'Content-Disposition: form-data; name="avatar"; filename="../../../nested/dir/icon.png"',
      "Content-Type: image/png",
      "",
      "PNGDATA",
      `--${boundary}`,
      'Content-Disposition: form-data; name="unnamed"; filename=""',
      "Content-Type: text/plain",
      "",
      "anon",
      `--${boundary}--`,
      "",
    ].join("\r\n");

    const uploadResponse = await fetch(
      new Request("http://service.example/public/files/post", {
        method: "POST",
        headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
        body: multipartPayload,
      }),
    );
    assert.equal(uploadResponse.status, 200);
    assert.deepEqual((await uploadResponse.json()).data, {
      title: "release",
      tags: ["v1"],
      files: [
        { field: "avatar", size: 7, contentType: "image/png", filename: "icon.png" },
        { field: "unnamed", size: 4, contentType: "text/plain" },
      ],
    });

    const emptyFilePayload = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="title"',
      "",
      "release",
      `--${boundary}`,
      'Content-Disposition: form-data; name="avatar"; filename="empty.png"',
      "Content-Type: image/png",
      "",
      "",
      `--${boundary}--`,
      "",
    ].join("\r\n");

    const rejectedEmptyFile = await fetch(
      new Request("http://service.example/public/files/post", {
        method: "POST",
        headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
        body: emptyFilePayload,
      }),
    );
    assert.equal(rejectedEmptyFile.status, 400);
    const rejectedEmptyBody = await rejectedEmptyFile.json();
    assert.equal(rejectedEmptyBody.error.code, "invalid_input");
    assert.equal(rejectedEmptyBody.error.details.part, "files");
    assert.deepEqual(rejectedEmptyBody.error.details.issues, [
      { path: "0", code: "too_small", message: "File must not be empty" },
    ]);

    const invalidBodyField = await fetch(
      new Request("http://service.example/_/public/echo/post", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-request-id": "req-invalid-body",
        },
        body: JSON.stringify({ name: 123 }),
      }),
    );
    assert.equal(invalidBodyField.status, 400);
    assert.deepEqual(await invalidBodyField.json(), {
      data: null,
      error: {
        code: "invalid_input",
        message: "Invalid input",
        details: {
          part: "body",
          issues: [
            { path: "name", code: "invalid_type", message: "Value must be a string" },
          ],
        },
      },
      meta: { requestId: "req-invalid-body" },
    });

    const quotedSemiPayload = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="title"',
      "",
      "semi;filename=not-a-file.png",
      `--${boundary}`,
      'Content-Disposition: form-data; name="avatar"; filename=".."',
      "Content-Type: image/png",
      "",
      "DOTDOT",
      `--${boundary}--`,
      "",
    ].join("\r\n");
    const quotedSemiResponse = await fetch(
      new Request("http://service.example/public/files/post", {
        method: "POST",
        headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
        body: quotedSemiPayload,
      }),
    );
    assert.equal(quotedSemiResponse.status, 200);
    assert.deepEqual((await quotedSemiResponse.json()).data, {
      title: "semi;filename=not-a-file.png",
      tags: [],
      files: [{ field: "avatar", size: 6, contentType: "image/png" }],
    });

    const badCharset = await fetch(
      new Request("http://service.example/public/note/post", {
        method: "POST",
        headers: { "content-type": "text/plain; charset=gbk" },
        body: "widget",
      }),
    );
    assert.equal(badCharset.status, 415);
    assert.equal((await badCharset.json()).error.code, "unsupported_media_type");

    const emptyCharset = await fetch(
      new Request("http://service.example/public/note/post", {
        method: "POST",
        headers: { 'content-type': 'text/plain; charset=""' },
        body: "widget",
      }),
    );
    assert.equal(emptyCharset.status, 415);

    const invalidUtf8 = await fetch(
      new Request("http://service.example/public/echo/post", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: new Uint8Array([0xff, 0xfe]),
      }),
    );
    assert.equal(invalidUtf8.status, 415);

    const tooLargeJson = await fetch(
      new Request("http://service.example/public/note/post", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: new Uint8Array(1024 * 1024 + 1),
      }),
    );
    assert.equal(tooLargeJson.status, 413);
    assert.equal((await tooLargeJson.json()).error.code, "input_too_large");

    const streamed = await fetch(
      new Request("http://service.example/public/note/stream", {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: "streamed",
      }),
    );
    assert.equal(await streamed.text(), "application/octet-stream:streamed");

    const streamedWithoutContentType = await fetch(
      new Request("http://service.example/public/note/stream", {
        method: "POST",
        body: new Uint8Array([114, 97, 119]),
      }),
    );
    assert.equal(await streamedWithoutContentType.text(), "application/octet-stream:raw");

    const trailingSlashOk = await fetch(
      new Request("http://service.example/public/echo/get/?id=slash"),
    );
    assert.equal(trailingSlashOk.status, 200);
    const doubleSlashNotFound = await fetch(
      new Request("http://service.example/public//echo"),
    );
    assert.equal(doubleSlashNotFound.status, 404);
  });

  it("supports lazy cookies, preserves headers and Set-Cookie on ctx.fail, and restricts redirect to internal paths", async () => {
    const fetch = await gateway(testApp(["https://admin.example"], undefined, "production"));

    const cookieSuccess = await fetch(
      new Request("http://service.example/public/note/cookie", {
        method: "POST",
        headers: { cookie: "session=old%20val; other=1" },
      }),
    );
    assert.equal(cookieSuccess.status, 200);
    assert.deepEqual((await cookieSuccess.json()).data, { incoming: "old val" });
    const setCookies = cookieSuccess.headers.getSetCookie();
    assert.equal(setCookies.length, 3);
    assert.equal(
      setCookies.some((item) => item.startsWith("session=v2;") && item.includes("Secure") && !item.includes("HttpOnly")),
      true,
    );
    assert.equal(
      setCookies.some((item) => item.startsWith("theme=dark;") && item.includes("HttpOnly") && item.includes("Secure")),
      true,
    );
    assert.equal(
      setCookies.some((item) => item.startsWith("legacy=;") && item.includes("Max-Age=0")),
      true,
    );

    const cookieFailure = await fetch(
      new Request("http://service.example/public/note/cookie?fail=1", {
        method: "POST",
      }),
    );
    assert.equal(cookieFailure.status, 401);
    assert.equal(cookieFailure.headers.get("x-failed-stage"), "auth");
    assert.equal(cookieFailure.headers.getSetCookie().length, 3);
    const failedBody = await cookieFailure.json();
    assert.equal(failedBody.data, null);
    assert.equal(failedBody.error.code, "unauthenticated");

    const validRedirect = await fetch(
      new Request("http://service.example/public/note/jump?to=/welcome", {
        redirect: "manual",
      }),
    );
    assert.equal(validRedirect.status, 302);
    assert.equal(validRedirect.headers.get("location"), "/welcome");

    for (const unsafe of ["//evil.example", "https://evil.example", "/\\evil.example"]) {
      const rejectedRedirect = await fetch(
        new Request(
          `http://service.example/public/note/jump?to=${encodeURIComponent(unsafe)}`,
          { redirect: "manual" },
        ),
      );
      assert.equal(rejectedRedirect.status, 500);
      assert.equal(rejectedRedirect.headers.get("location"), null);
    }
  });

  it("shares the execution chain with direct call and returns { result, headers }", async () => {
    const runtime = await openServiceRuntime(application, testApp());
    const stoppedResponse = await createServiceGateway(runtime)(
      new Request("http://service.example/public/note/get"),
    );
    assert.equal(stoppedResponse.status, 204);
    assert.equal(await stoppedResponse.text(), "");

    const { result, headers } = await runtime.call("GET public.echo.get", {
      query: { id: "direct", tag: ["x", "y"] },
      headers: { "accept-language": "zh-CN" },
    });
    assert.equal(headers.get("x-marked"), "1");
    assert.equal(headers.get("vary"), "Accept-Language");
    assert.equal(result.type, "json");
    if (result.type === "json") {
      assert.deepEqual(result.data, {
        id: "direct",
        tags: ["x", "y"],
        rawEmpty: null,
        method: "GET",
        auth: "user",
        authSeen: "public",
        from: "user",
        demo: true,
        demoSeen: null,
        seen: "direct",
        flagged: true,
        transport: "direct",
        outer: true,
      });
    }

    const cookieCall = await runtime.call("POST public.note.cookie", {
      headers: { cookie: "session=from-ssr", "x-request-id": "req-from-header" },
    });
    assert.equal(cookieCall.headers.getSetCookie().length, 3);
    assert.equal(cookieCall.result.type, "json");
    if (cookieCall.result.type === "json") {
      assert.deepEqual(cookieCall.result.data, { incoming: "from-ssr" });
    }

    await assert.rejects(
      () =>
        runtime.call("POST public.note.cookie", {
          query: { fail: "1" },
          headers: { "x-request-id": "req-fail-from-header" },
        }),
      (error: unknown) => {
        assert.equal((error as { requestId?: string }).requestId, "req-fail-from-header");
        return true;
      },
    );
  });

  it("matches a direct call only when the method equals the registered method", async () => {
    const runtime = await openServiceRuntime(application, testApp());
    const matched = await runtime.call("ANY public.echo.any", {
      body: { reason: "direct" },
    });
    assert.equal(matched.result.type, "json");
    if (matched.result.type === "json") {
      assert.deepEqual(matched.result.data, {
        fallback: true,
        method: "ANY",
        body: { reason: "direct" },
        outer: true,
      });
    }

    await assert.rejects(
      () => runtime.call("DELETE public.echo.any"),
      (error: unknown) => {
        assert.ok(error instanceof ServiceFailure);
        assert.equal(error.status, 405);
        assert.equal(error.code, "method_not_allowed");
        assert.deepEqual(error.details, { allow: "ANY" });
        return true;
      },
    );
    await assert.rejects(
      () => runtime.call("POST public.echo.get"),
      (error: unknown) => {
        assert.ok(error instanceof ServiceFailure);
        assert.equal(error.status, 405);
        assert.equal(error.code, "method_not_allowed");
        assert.deepEqual(error.details, { allow: "GET" });
        return true;
      },
    );
    await assert.rejects(
      () => Reflect.apply(runtime.call, runtime, ["HEAD public.echo.get"]),
      (error: unknown) => error instanceof TypeError,
    );
    await assert.rejects(
      () => Reflect.apply(runtime.call, runtime, ["public.echo.get"]),
      (error: unknown) => error instanceof TypeError,
    );
    await assert.rejects(
      () => runtime.call("GET public.echo"),
      (error: unknown) => error instanceof TypeError,
    );
    await assert.rejects(
      () => runtime.call("GET public.note.cookie"),
      (error: unknown) => {
        assert.ok(error instanceof ServiceFailure);
        assert.equal(error.status, 405);
        assert.equal(error.code, "method_not_allowed");
        assert.deepEqual(error.details, { allow: "POST" });
        return true;
      },
    );
    await assert.rejects(
      () => runtime.call("GET public.missing.get"),
      (error: unknown) => {
        assert.ok(error instanceof ServiceFailure);
        assert.equal(error.status, 404);
        assert.equal(error.code, "route_not_found");
        return true;
      },
    );
    await assert.rejects(
      () => runtime.call("GET public.echo.absent"),
      (error: unknown) => {
        assert.ok(error instanceof ServiceFailure);
        assert.equal(error.status, 404);
        assert.equal(error.code, "route_not_found");
        return true;
      },
    );
  });

  it("writes text, file, SSE, and NDJSON responses with ndjson_stream_failed fallback", async () => {
    const fetch = await gateway();

    const noted = await fetch(
      new Request("http://service.example/public/note/post", {
        method: "POST",
        headers: { "content-type": "text/plain; charset=utf-8" },
        body: "widget",
      }),
    );
    assert.equal(noted.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(await noted.text(), "echo:widget");

    const download = await fetch(new Request("http://service.example/public/files/raw"));
    assert.equal(download.headers.get("cache-control"), "public, max-age=60");
    assert.equal(download.headers.get("cache-tag"), "cms:site:1");
    assert.match(download.headers.get("content-disposition") ?? "", /filename\*=UTF-8''/);
    assert.equal(await download.text(), "raw-bytes");

    const events = await fetch(new Request("http://service.example/public/note/feed"));
    assert.equal(events.headers.get("content-type"), "text/event-stream");
    assert.equal(await events.text(), "event: ping\n\n");

    const spoken = await fetch(
      new Request("http://service.example/public/note/speak", { method: "POST" }),
    );
    assert.equal(spoken.headers.get("content-type"), "application/x-ndjson; charset=utf-8");
    assert.equal(spoken.headers.get("x-accel-buffering"), "no");
    assert.deepEqual(parseNdjson(await spoken.text()), [
      { type: "delta", delta: "hello" },
      { type: "done" },
    ]);

    const failed = await fetch(
      new Request("http://service.example/public/note/fail", { method: "POST" }),
    );
    const failedEvents = parseNdjson(await failed.text());
    assert.equal(JSON.stringify(failedEvents).includes("provider secret"), false);
    assert.equal(failedEvents.at(-1)?.type, "done");
    assert.equal(
      failedEvents.some(
        (event) => event.type === "error" && event.code === "ndjson_stream_failed",
      ),
      true,
    );
  });

  it("preserves Cloudflare geolocation when rewriting Service API requests", async () => {
    const request = new Request("https://example.com/_/public/analytics/collect", {
      method: "POST",
      body: "{}",
    });
    const cf = { country: "JP", regionCode: "13", colo: "NRT" };
    Object.defineProperty(request, "cf", { value: cf });

    const rewritten = toServiceRequest(request);
    assert.equal(new URL(rewritten.url).pathname, "/public/analytics/collect");
    assert.equal(Reflect.get(rewritten, "cf"), cf);
    assert.equal(await rewritten.text(), "{}");
  });

  it("reuses AppContext per host environment and stores cache values in the file driver", async () => {
    const rewritten = toServiceRequest(new Request("http://localhost:3000/_/public/echo?id=1"));
    assert.equal(new URL(rewritten.url).pathname, "/public/echo");

    const env = {
      SERVICE_ORIGINS: "https://admin.example, https://www.example",
      APP_KEY: "  app-key-0123456789abcdef0123456789  ",
      NODE_ENV: "production",
    };
    const host = {
      environment: env,
      deployment: "workers" as const,
      mode: "production" as const,
    };
    const app1 = resolveServiceAppContext(host);
    const app2 = resolveServiceAppContext(host);
    assert.equal(app1, app2);
    assert.deepEqual(app1.configuration.allowedOrigins, [
      "https://admin.example",
      "https://www.example",
    ]);
    assert.equal(app1.secrets.appKey, "app-key-0123456789abcdef0123456789");

    await assert.rejects(() => app1.database(), /DB binding is not configured/);
    await assert.rejects(() => app1.cache(), /SERVICE_CACHE binding is not configured/);

    assert.throws(
      () =>
        createServiceAppContext({
          environment: { SERVICE_ORIGINS: "https://admin.example/path" },
          deployment: "standalone",
          mode: "test",
        }),
      /SERVICE_ORIGINS/,
    );

    const workerHost = readServiceHost({
      runtime: { env: { NODE_ENV: "test", SERVICE_ORIGINS: "" } },
    });
    assert.equal(workerHost.deployment, "workers");
    assert.equal(workerHost.mode, "test");
    const previousDeployment = process.env.SERVICE_DEPLOYMENT;
    try {
      delete process.env.SERVICE_DEPLOYMENT;
      assert.equal(readServiceHost({}).deployment, "standalone");
      process.env.SERVICE_DEPLOYMENT = "container";
      assert.equal(readServiceHost({}).deployment, "container");
      assert.equal(
        readServiceHost({ runtime: { env: { NODE_ENV: "production" } } }).deployment,
        "workers",
      );
      process.env.SERVICE_DEPLOYMENT = "edge";
      assert.throws(() => readServiceHost({}), /SERVICE_DEPLOYMENT must be standalone or container/);
    } finally {
      if (previousDeployment === undefined) delete process.env.SERVICE_DEPLOYMENT;
      else process.env.SERVICE_DEPLOYMENT = previousDeployment;
    }

    const response = await handleServiceRequest(
      new Request("http://localhost:3000/_/public/echo"),
      {
        environment: {},
        deployment: "standalone",
        mode: "test",
      },
    );
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error.code, "route_not_found");
  });

  it("maps an aborted request to request_aborted", async () => {
    let release: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const holding = defineServiceApplication({
      modules: [
        defineRouteModule("hold", {
          routes: [
            defineRoute("GET public.hold.get", {
              async handler(ctx) {
                markStarted?.();
                await gate;
                return ctx.json({ ok: true });
              },
            }),
          ],
        }),
      ],
    });
    const runtime = await openServiceRuntime(holding, testApp());
    const fetch = createServiceGateway(runtime);
    const controller = new AbortController();
    const pending = fetch(
      new Request("http://service.example/public/hold/get", { signal: controller.signal }),
    );
    await started;
    controller.abort();
    try {
      const response = await pending;
      assert.equal(response.status, 499);
      assert.equal((await response.json()).error.code, "request_aborted");
    } finally {
      release?.();
    }

    const direct = new AbortController();
    direct.abort();
    await assert.rejects(
      () => runtime.call("GET public.hold.get", { signal: direct.signal }),
      (error: unknown) => {
        assert.ok(error instanceof ServiceFailure);
        assert.equal(error.status, 499);
        assert.equal(error.code, "request_aborted");
        return true;
      },
    );
  });

  it("reads and writes string values through the standalone file cache", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-cache-"));
    try {
      const app = createServiceAppContext({
        environment: { CACHE_DIR: directory, NODE_ENV: "test" },
        deployment: "standalone",
        mode: "test",
      });
      const cache = await app.cache();
      assert.equal(await cache.get("site.home"), null);
      await cache.put("site.home", "{\"title\":\"Home\"}");
      assert.equal(await cache.get("site.home"), "{\"title\":\"Home\"}");
      await cache.put("site.home", "fresh", { expirationTtl: 60 });
      assert.equal(await cache.get("site.home"), "fresh");
      await cache.delete("site.home");
      assert.equal(await cache.get("site.home"), null);
      await assert.rejects(
        () => cache.put("", "x"),
        /Invalid cache key/,
      );
      await assert.rejects(
        () => cache.put("site.home", "x", { expirationTtl: 0 }),
        /Invalid cache expiration TTL/,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("returns the same value from platform cache and service cache", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-cache-shared-"));
    try {
      const environment = { CACHE_DIR: directory, NODE_ENV: "test" };
      const app = createServiceAppContext({
        environment,
        deployment: "standalone",
        mode: "test",
      });
      const serviceCache = await app.cache();
      const { openCache } = await import("@platform/cache/index.ts");
      const themeCache = await openCache("standalone", environment);
      await serviceCache.put("shared.key", "same");
      assert.equal(await themeCache.get("shared.key"), "same");
      await themeCache.put("shared.key", "updated");
      assert.equal(await serviceCache.get("shared.key"), "updated");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps container cache on redis and lets standalone opt into redis", async () => {
    const directory = join(tmpdir(), `sitenera-cache-unused-${Date.now()}`);
    const container = createServiceAppContext({
      environment: { CACHE_DIR: directory, NODE_ENV: "test" },
      deployment: "container",
      mode: "test",
    });
    await assert.rejects(() => container.cache(), /CACHE_REDIS_URL is not configured/);

    const standalone = createServiceAppContext({
      environment: {
        CACHE_DIR: directory,
        CACHE_REDIS_URL: "http://127.0.0.1:6379",
        NODE_ENV: "test",
      },
      deployment: "standalone",
      mode: "test",
    });
    await assert.rejects(
      () => standalone.cache(),
      /CACHE_REDIS_URL must be a redis:\/\/ or rediss:\/\/ URL/,
    );
    assert.throws(
      () => createServiceAppContext({
        environment: {
          APP_NAME: "bad name",
          CACHE_REDIS_URL: "redis://127.0.0.1:6379",
          NODE_ENV: "test",
        },
        deployment: "container",
        mode: "test",
      }),
      /APP_NAME/,
    );
    assert.equal(existsSync(directory), false);
  });

  it("writes the default standalone cache under packages/platform/runtime/cache", async () => {
    const previousDeployment = process.env.SERVICE_DEPLOYMENT;
    delete process.env.SERVICE_DEPLOYMENT;
    const key = `runtime.cache.${Date.now()}`;
    const digest = createHash("sha256").update(key).digest("hex");
    const file = join(readRepositoryRoot(), "packages/platform/runtime/cache", digest.slice(0, 2), `${digest}.json`);
    try {
      const app = createServiceAppContext({
        environment: { NODE_ENV: "test" },
        deployment: "standalone",
        mode: "test",
      });
      const cache = await app.cache();
      await cache.put(key, "ok");
      assert.equal(existsSync(file), true);
      assert.equal(await cache.get(key), "ok");
      await cache.delete(key);
      assert.equal(existsSync(file), false);
    } finally {
      await rm(file, { force: true });
      if (previousDeployment === undefined) delete process.env.SERVICE_DEPLOYMENT;
      else process.env.SERVICE_DEPLOYMENT = previousDeployment;
    }
  });

  it("resolves Cloudflare geo and bot management, and uses the database when the country is missing", async () => {
    const fetch = await gateway();
    const cloudflareRequest = new Request("http://service.example/public/echo/client", {
      headers: { "user-agent": "curl/8.0" },
    });
    Object.defineProperty(cloudflareRequest, "cf", {
      value: {
        country: "US",
        city: "Austin",
        colo: "DFW",
        asn: 15169,
        asOrganization: "Example Edge",
        botManagement: {
          score: 1,
          verifiedBot: true,
          verifiedBotCategory: "Search Engine Crawler",
          ja3Hash: "ja3-hash",
        },
      },
    });
    const cloudflareResponse = await fetch(cloudflareRequest);
    assert.equal(cloudflareResponse.status, 200);
    const cloudflareBody = await cloudflareResponse.json();
    assert.equal(cloudflareBody.data.outer, true);
    assert.equal(cloudflareBody.data.geo.source, "cloudflare");
    assert.equal(cloudflareBody.data.geo.capabilityLevel, "full");
    assert.equal(cloudflareBody.data.geo.countryCode, "US");
    assert.equal(cloudflareBody.data.geo.city, "Austin");
    assert.equal(cloudflareBody.data.geo.edgeColo, "DFW");
    assert.equal(cloudflareBody.data.geo.asn, 15169);
    assert.equal(cloudflareBody.data.bot.isBot, true);
    assert.equal(cloudflareBody.data.bot.isVerifiedBot, true);
    assert.equal(cloudflareBody.data.bot.source, "cloudflare");
    assert.equal(cloudflareBody.data.bot.classification, "verified-bot");
    assert.equal(cloudflareBody.data.bot.botScore, 1);
    assert.equal(cloudflareBody.data.bot.verifiedBotCategory, "Search Engine Crawler");
    assert.equal(cloudflareBody.data.bot.ja3Hash, "ja3-hash");

    let geoLookups = 0;
    const database = {
      describe: () => ({
        provider: "maxmind-mmdb" as const,
        availability: { country: true, city: true, asn: true },
      }),
      lookupIp: async () => {
        geoLookups += 1;
        return { countryCode: "JP", city: "Tokyo", asn: 2516, asOrganization: "Example ISP" };
      },
    };
    const runtime = await openServiceRuntime(
      application,
      createAppContext({
        platform: { deployment: "standalone", mode: "test" },
        configuration: { allowedOrigins: ["https://admin.example"], trustProxy: true },
        capabilities: defineCapabilities([
          defineCapability("geo", async () => createGeoService({ geo: database })),
          defineCapability("bot", async (app) => createBot(app)),
        ]),
      }),
    );
    const filled = await createServiceGateway(runtime)(
      new Request("http://service.example/public/echo/client", {
        headers: {
          "x-forwarded-for": "203.0.113.8, 10.0.0.1",
          "user-agent": "Mozilla/5.0",
        },
      }),
    );
    const filledBody = await filled.json();
    assert.equal(filledBody.data.geo.source, "geoip");
    assert.equal(filledBody.data.geo.ipAddress, "10.0.0.1");
    assert.equal(filledBody.data.geo.countryCode, "JP");
    assert.equal(filledBody.data.geo.city, "Tokyo");
    assert.equal(filledBody.data.geo.asn, 2516);
    assert.equal(filledBody.data.bot.source, "heuristic");
    assert.equal(filledBody.data.bot.isBot, false);
    assert.equal(filledBody.data.bot.classification, "likely-human");

    const partial = await runtime.call("GET public.echo.client", {
      headers: {
        "user-agent": "Googlebot/2.1",
        "x-forwarded-for": "203.0.113.8",
      },
      cf: { country: "DE" },
    });
    assert.equal(partial.result.type, "json");
    if (partial.result.type === "json") {
      const data = partial.result.data as {
        geo: { source: string; countryCode: string; city: string; asn: number };
        bot: { source: string; isBot: boolean; classification: string };
      };
      assert.equal(data.geo.source, "cloudflare");
      assert.equal(data.geo.countryCode, "DE");
      assert.equal(data.geo.city, undefined);
      assert.equal(data.geo.asn, undefined);
      assert.equal(geoLookups, 1);
      assert.equal(data.bot.source, "heuristic");
      assert.equal(data.bot.isBot, true);
      assert.equal(data.bot.classification, "automated");
    }

    const untrusted = await openServiceRuntime(
      application,
      createAppContext({
        platform: { deployment: "standalone", mode: "test" },
        configuration: { allowedOrigins: [], trustProxy: false },
        capabilities: appCapabilities,
      }),
    );
    const ignored = await untrusted.call("GET public.echo.client", {
      headers: {
        "cf-bot-score": "1",
        "x-forwarded-for": "203.0.113.9",
        "user-agent": "Mozilla/5.0",
      },
    });
    if (ignored.result.type === "json") {
      const data = ignored.result.data as {
        geo: { ipAddress?: string; source: string };
        bot: { source: string; botScore?: number };
      };
      assert.equal(data.geo.ipAddress, undefined);
      assert.equal(data.geo.source, "none");
      assert.equal(data.bot.source, "heuristic");
      assert.equal(data.bot.botScore, 99);
    }

    const direct = stampConnectionIp(new Request("http://service.example/public/echo/client", {
      headers: {
        "x-sitenera-connection-ip": "198.51.100.9",
        "x-forwarded-for": "203.0.113.8",
        "user-agent": "Mozilla/5.0",
      },
    }), "::ffff:203.0.113.10");
    const peered = await createServiceGateway(untrusted)(direct);
    const peeredBody = await peered.json() as { data: { geo: { ipAddress?: string } } };
    assert.equal(peeredBody.data.geo.ipAddress, "203.0.113.10");

    const forwarded = stampConnectionIp(new Request("http://service.example/public/echo/client", {
      headers: {
        "x-forwarded-for": "203.0.113.8, 10.0.0.1",
        "user-agent": "Mozilla/5.0",
      },
    }), "192.0.2.1");
    const proxied = await createServiceGateway(runtime)(forwarded);
    const proxiedBody = await proxied.json() as { data: { geo: { ipAddress?: string } } };
    assert.equal(proxiedBody.data.geo.ipAddress, "10.0.0.1");
  });

  it("merges global, audience, module, and route middlewares from the outside in", async () => {
    const order: string[] = [];
    const push = (name: string) =>
      defineRouteMiddleware(async (_ctx, next) => {
        order.push(name);
        return next();
      });
    const named = defineRouteMiddleware("trace", async (_ctx, next) => {
      order.push("named");
      return next();
    });
    const registry = defineRouteMiddlewares([named]);
    const scopes = defineRouteScopeMiddlewares(registry, {
      global: ["trace", push("global")],
      public: [push("public")],
      partner: [push("partner")],
    });
    const layered = defineServiceApplication({
      modules: defineRouteModules([
        defineRouteModule("layer", {
          middlewares: [push("module")],
          routes: [
            defineRoute("GET public.layer.get", {
              middlewares: [push("route")],
              handler(ctx) {
                order.push("handler");
                return ctx.json({ audience: ctx.mate.audience });
              },
            }),
            defineRoute("GET user.layer.get", {
              handler(ctx) {
                order.push("user");
                return ctx.json({ audience: ctx.mate.audience });
              },
            }),
          ],
        }),
      ]),
      middleware: registry,
      scopes,
    });
    const runtime = await openServiceRuntime(layered, testApp());
    await runtime.call("GET public.layer.get");
    assert.deepEqual(order, ["named", "global", "public", "module", "route", "handler"]);
    order.length = 0;
    await runtime.call("GET user.layer.get");
    assert.deepEqual(order, ["named", "global", "module", "user"]);

    assert.throws(
      () =>
        defineRouteScopeMiddlewares(
          defineRouteMiddlewares([
            defineRouteMiddleware("public", async (_ctx, next) => next()),
          ]),
          { public: [] },
        ),
      /cannot be a named middleware: public/,
    );
    assert.throws(
      () => defineRouteScopeMiddlewares([], { global: ["missing"] }),
      /Unknown route middleware: global -> missing/,
    );
    assert.throws(
      () => defineRouteScopeMiddlewares([], { Public: [] }),
      /Invalid route scope middleware key: Public/,
    );
    assert.throws(
      () =>
        defineServiceApplication({
          modules: defineRouteModules([]),
          scopes: { kind: "route-scope-middlewares" } as unknown as ReturnType<
            typeof defineRouteScopeMiddlewares
          >,
        }),
      /Invalid route scope middlewares/,
    );
    const blocked = defineServiceApplication({
      modules: defineRouteModules([
        defineRouteModule("blocked", {
          routes: [
            defineRoute("GET public.blocked.get", {
              middlewares: ["global"],
              handler: (ctx) => ctx.json(null),
            }),
          ],
        }),
      ]),
      middleware: registry,
      scopes,
    });
    await assert.rejects(
      () => openServiceRuntime(blocked, testApp()).then((next) => next.call("GET public.blocked.get")),
      (error: unknown) => {
        assert.ok(error instanceof ServiceFailure);
        assert.equal(error.status, 500);
        assert.match(
          String(error.cause),
          /Scope middleware is applied by key and cannot be referenced: public.blocked.get -> global/,
        );
        return true;
      },
    );
  });

  it("validates route specifications, middleware placement, and mate immutability", async () => {
    assert.throws(
      () => defineRoute("GET get", { handler: (ctx) => ctx.json(null) }),
      /Invalid route name/,
    );
    assert.throws(
      () => defineRoute("GET global.catalog.get", { handler: (ctx) => ctx.json(null) }),
      /Invalid route audience/,
    );
    assert.equal(
      defineRoute("GET shop.catalog.get", { handler: (ctx) => ctx.json(null) }).mate.audience,
      "shop",
    );
    assert.throws(
      () => defineRoute("GET  public.echo.get", { handler: (ctx) => ctx.json(null) }),
      /Invalid route specification/,
    );
    assert.equal(
      defineRoute("POST public.echo.get", { handler: (ctx) => ctx.json(null) }).mate.path,
      "/public/echo/get",
    );
    assert.equal(
      defineRoute("DELETE public.config.get", { handler: (ctx) => ctx.json(null) }).mate.path,
      "/public/config/get",
    );
    assert.equal(
      defineRoute("GET public.echo.any", { handler: (ctx) => ctx.json(null) }).mate.path,
      "/public/echo/any",
    );
    assert.equal(
      defineRoute("ANY public.echo.webhook", { handler: (ctx) => ctx.json(null) }).mate.path,
      "/public/echo/webhook",
    );
    const duplicated = defineServiceApplication({
      modules: defineRouteModules([
        defineRouteModule("item", {
          routes: [
            defineRoute("GET public.item.get", { handler: (ctx) => ctx.json(null) }),
            defineRoute("GET public.item.get", { handler: (ctx) => ctx.json(null) }),
          ],
        }),
      ]),
    });
    await assert.rejects(
      () => openServiceRuntime(duplicated, testApp()).then((runtime) => runtime.call("GET public.item.get")),
      (error: unknown) => {
        assert.ok(error instanceof ServiceFailure);
        assert.equal(error.status, 500);
        assert.match(String(error.cause), /Duplicate route: GET \/public\/item\/get/);
        return true;
      },
    );
    assert.throws(
      () =>
        defineRouteModule("echo", {
          middlewares: [mark as unknown as ReturnType<typeof defineRouteMiddleware>],
          routes: [echo],
        }),
      /Named route middleware must be referenced by name/,
    );
    assert.throws(
      () =>
        Reflect.apply(defineRouteMiddlewares, undefined, [[defineRouteMiddleware(async (_ctx, next) => next())]]),
      /only accepts named middlewares/,
    );
    const recorded = defineRouteMiddlewares({
      trace: defineRouteMiddleware(async (_ctx, next) => next()),
    });
    assert.equal(recorded[0]?.name, "trace");
    assert.equal(recorded[0]?.kind, "named-route-middleware");
    assert.throws(
      () => defineRouteMiddlewares({ Trace: defineRouteMiddleware(async (_ctx, next) => next()) }),
      /Invalid route middleware name: Trace/,
    );
    assert.throws(
      () =>
        defineRouteMiddlewares({
          trace: {} as unknown as ReturnType<typeof defineRouteMiddleware>,
        }),
      /Invalid route middleware: trace/,
    );
    assert.throws(() => defineRouteMate({ name: "user.echo.get" }), /cannot change name/);
    assert.throws(
      () =>
        defineRouteModule("echo", {
          mates: [{ method: "POST" }],
          routes: [echo],
        }),
      /cannot change method/,
    );
    assert.throws(
      () =>
        defineRoute("GET public.echo.get", {
          mates: [{ method: "POST" }],
          handler: (ctx) => ctx.json(null),
        }),
      /cannot change method/,
    );
    const defaultedSingle = defineValidator((s) =>
      s.object({
        page: s.single(s.coerce.integer().min(1)).default(1),
        keyword: s.single(s.string().trim()).check((value) => value.length > 0),
        note: s.single(s.string()).optional().nullable(),
      }),
    );
    assert.deepEqual(defaultedSingle.parse({ keyword: ["  hello  "] }), {
      page: 1,
      keyword: "hello",
    });
    assert.deepEqual(defaultedSingle.parse({ keyword: ["hi"], note: null }), {
      page: 1,
      keyword: "hi",
      note: null,
    });
  });
});
