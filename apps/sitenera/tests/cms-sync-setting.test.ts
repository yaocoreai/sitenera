import assert from "node:assert/strict";
import test from "node:test";
import type { Cache } from "@platform/capability/contracts.ts";
import { CmsValidationError } from "@service/features/cms/shared.ts";
import { readCurrentThemeSetting, readCurrentThemeTranslationCatalog, readThemeSetting } from "@service/features/cms/sync/setting.ts";
import { syncValidator } from "@service/features/cms/sync/validator.ts";
import { verifyEditorTicket } from "@service/features/cms/theme/service.ts";

const origin = "http://theme.test";

test("cms-sync reads the theme definition from /_setting_ with the editor ticket", async () => {
  const calls: { url: string; authorization: string | null; redirect: RequestRedirect | undefined }[] = [];
  const theme = await readThemeSetting(origin, "ticket-1", [origin], async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push({
      url,
      authorization: new Headers(init?.headers).get("authorization"),
      redirect: init?.redirect,
    });
    return new Response(JSON.stringify({
      data: {
        package: { key: "studio", name: "Studio", version: "1.0.0" },
        site: { properties: [{ key: "title", label: "Site title", type: "text", required: true, locale: true }] },
        modules: [{ key: "page", name: "\u9875\u9762", kind: "page", routePrefix: "", templateKey: "page", entryProperties: [] }],
      },
    }), { status: 200, headers: { "content-type": "application/json" } });
  });
  assert.deepEqual(calls, [{
    url: "http://theme.test/_setting_",
    authorization: "Bearer ticket-1",
    redirect: "error",
  }]);
  assert.equal(theme.modules?.[0]?.key, "page");
  assert.equal(theme.site?.properties?.[0]?.key, "title");
});

test("cms-sync keeps module visibility from the theme manifest", async () => {
  const theme = await readThemeSetting(origin, "ticket-1", [origin], async () => new Response(JSON.stringify({
    data: {
      modules: [
        { key: "page", name: "Page", kind: "page", visibility: "public", routePrefix: "" },
        { key: "note", name: "Note", kind: "model", visibility: "private" },
      ],
    },
  }), { status: 200 }));
  assert.equal(theme.modules?.[0]?.visibility, "public");
  assert.equal(theme.modules?.[1]?.visibility, "private");
  const noted = await readThemeSetting(origin, "ticket-1", [origin], async () => new Response(JSON.stringify({
    data: {
      site: { properties: [{ key: "note", label: "Note", type: "text", visibility: "private" }] },
    },
  }), { status: 200 }));
  assert.equal(noted.site?.properties?.[0]?.visibility, "private");
  await assert.rejects(
    () => readThemeSetting(origin, "ticket-1", [origin], async () => new Response(JSON.stringify({
      data: { site: { properties: [{ key: "note", label: "Note", type: "text", visibility: "hidden" }] } },
    }), { status: 200 })),
    (error: unknown) => error instanceof CmsValidationError && error.message.includes("site.properties.0.visibility"),
  );
  await assert.rejects(
    () => readThemeSetting(origin, "ticket-1", [origin], async () => new Response(JSON.stringify({
      data: { modules: [{ key: "page", name: "Page", visibility: "hidden", routePrefix: "" }] },
    }), { status: 200 })),
    (error: unknown) => error instanceof CmsValidationError && error.message.includes("modules.0.visibility"),
  );
});

test("cms-sync rejects a theme origin outside the allowed list before requesting it", async () => {
  let called = false;
  await assert.rejects(
    () => readThemeSetting("http://evil.test", "ticket-1", [origin], async () => {
      called = true;
      return new Response(null, { status: 200 });
    }),
    (error: unknown) => error instanceof CmsValidationError && error.message === "Invalid web origin",
  );
  assert.equal(called, false);
});

test("cms-sync rejects an unreadable theme settings response", async () => {
  await assert.rejects(
    () => readThemeSetting(origin, "ticket-1", [origin], async () => new Response(null, { status: 404 })),
    (error: unknown) => error instanceof CmsValidationError && error.message === "Theme settings could not be read",
  );
});

test("translation catalog lookup fails when the response body stalls past its deadline", async t => {
  const deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  const opened = Promise.withResolvers<void>();
  const catalog = readCurrentThemeTranslationCatalog({
    cache: memoryCache(),
    themeKey: "theme-key-0123456789abcdef0123456789",
    allowedOrigins: [origin],
  }, async (_input, init) => new Response(new ReadableStream({
    start(body) {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => body.error(signal.reason), { once: true });
      opened.resolve();
    },
  })));
  await opened.promise;
  deadline.abort();
  await assert.rejects(
    Promise.race([catalog, new Promise(resolve => setImmediate(resolve))]),
    (error: unknown) => error instanceof CmsValidationError && error.message === "Theme settings could not be read",
  );
});

test("cms-sync issues its own editor ticket for the first allowed origin", async () => {
  const cache = memoryCache();
  const themeKey = "theme-key-0123456789abcdef0123456789";
  const secondary = "http://other.test";
  let requested = "";
  let authorization = "";
  const theme = await readCurrentThemeSetting({
    cache,
    themeKey,
    allowedOrigins: [origin, secondary],
  }, async (input, init) => {
    requested = input instanceof Request ? input.url : String(input);
    authorization = new Headers(init?.headers).get("authorization") ?? "";
    return new Response(JSON.stringify({
      data: { modules: [{ key: "page", name: "\u9875\u9762", routePrefix: "" }] },
    }), { status: 200 });
  });
  const ticket = authorization.slice("Bearer ".length);
  const accepted = await verifyEditorTicket(cache, themeKey, { ticket, permission: "setting", webOrigin: origin });
  const rejected = await verifyEditorTicket(cache, themeKey, { ticket, permission: "setting", webOrigin: secondary });
  assert.equal(requested, "http://theme.test/_setting_");
  assert.match(authorization, /^Bearer [0-9a-f]{64}$/);
  assert.equal(accepted.valid, true);
  assert.equal(rejected.valid, false);
  assert.equal(theme.modules?.[0]?.key, "page");
});

test("cms-sync does not request theme settings without an origin or theme key", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return new Response(null, { status: 200 });
  };
  await assert.rejects(
    () => readCurrentThemeSetting({
      cache: memoryCache(),
      themeKey: "theme-key-0123456789abcdef0123456789",
      allowedOrigins: [],
    }, fetchImpl),
    (error: unknown) => error instanceof CmsValidationError && error.message === "Invalid web origin",
  );
  await assert.rejects(
    () => readCurrentThemeSetting({
      cache: memoryCache(),
      themeKey: "short",
      allowedOrigins: [origin],
    }, fetchImpl),
    (error: unknown) => error instanceof Error && error.message === "THEME_KEY is not configured",
  );
  assert.equal(called, false);
});

test("cms-sync accepts a site and mode without a client editor ticket", () => {
  const siteId = "11111111-1111-4111-8111-111111111111";
  assert.deepEqual(syncValidator.sync.parse({
    siteId,
    mode: "replace",
    ticket: "client-ticket",
    webOrigin: "http://evil.test",
  }), { siteId, mode: "replace" });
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
