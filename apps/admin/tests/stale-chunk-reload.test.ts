import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const root = new URL("../../../", import.meta.url);

function bootChunkRecovery(storageWritable = true) {
  const html = readFileSync(new URL("apps/admin/src/index.html", root), "utf8");
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .find(([, script]) => script.includes("sitenera-admin-chunk-reload"))?.[1];
  assert.ok(script);
  const listeners = new Map<string, (event: { payload: unknown }) => void>();
  const storage = new Map<string, string>();
  const window = { addEventListener: listeners.set.bind(listeners) };
  const timers: (() => void)[] = [];
  const navigations: string[] = [];
  const history: string[] = [];
  const dataset: Record<string, string> = {};
  runInNewContext(script, {
    window,
    URL,
    Date,
    history: { replaceState: (_state: unknown, _name: string, url: string) => history.push(url) },
    location: { href: "http://admin.test/dashboard?view=detail&sitenera-admin-chunk-reload=1", replace: (href: string) => navigations.push(href) },
    document: { documentElement: { dataset }, querySelector: () => ({ getAttribute: () => "/assets/main-current.js" }) },
    sessionStorage: {
      getItem: storage.get.bind(storage),
      setItem(key: string, value: string) {
        if (!storageWritable) throw new Error("Storage quota exceeded");
        storage.set(key, value);
      },
    },
    setTimeout: (callback: () => void) => timers.push(callback),
  });
  const api = (window as typeof window & { adminChunkRecovery: NonNullable<Window["adminChunkRecovery"]> }).adminChunkRecovery;
  const emit = (error: unknown) => listeners.get("vite:preloadError")?.({ payload: error });
  const flush = () => timers.splice(0).forEach((callback) => callback());
  return { api, emit, flush, navigations, dataset, history };
}

test("a stale admin chunk reloads once with the other route parameters intact", async () => {
  const { api, emit, flush, navigations, dataset, history } = bootChunkRecovery();
  assert.deepEqual(history, ["/dashboard?view=detail"]);
  const error = new Error("Failed loading a page chunk");
  emit(error);
  const reload = api.expectReload(error);
  flush();
  assert.equal(await reload, true);
  assert.equal(navigations.length, 1);
  assert.equal(new URL(navigations[0]!).searchParams.get("view"), "detail");
  assert.ok(new URL(navigations[0]!).searchParams.get("sitenera-admin-chunk-reload"));
  assert.equal(dataset.chunkReload, "1");
  emit(error);
  assert.equal(api.expectReload(error), undefined);
  flush();
  assert.equal(navigations.length, 1);
  const router = readFileSync(new URL("apps/admin/src/app/router.tsx", root), "utf8");
  assert.match(router, /chunkReloadStarted\(\) \|\| await expectAdminChunkReload\(error, next && router.createHref\(next\)\)/);
  assert.match(router, /return new Promise<\{ Component: ComponentType \}>\(\(\) => undefined\)/);
});

test("a route chunk retries the requested destination instead of reloading the previous page", async () => {
  const { api, emit, flush, navigations } = bootChunkRecovery();
  const error = new Error("The destination page chunk failed");
  emit(error);
  const reload = api.expectReload(error, "/cms/modules?view=entries#selected");
  flush();
  assert.equal(await reload, true);
  const location = new URL(navigations[0]!);
  assert.equal(location.pathname, "/cms/modules");
  assert.equal(location.searchParams.get("view"), "entries");
  assert.equal(location.hash, "#selected");
});

test("optional agent preload failures leave the current document and reload budget intact", () => {
  const { api, emit, flush, navigations, dataset } = bootChunkRecovery();
  const optional = new Error("Failed loading an Agent chunk");
  emit(optional);
  api.ignoreOptional(optional);
  flush();
  assert.deepEqual(navigations, []);
  assert.equal(dataset.chunkReload, undefined);
  emit(new Error("Failed loading a required chunk"));
  flush();
  assert.equal(navigations.length, 1);
});

test("a shared failed chunk still reloads when a business page needs it", async () => {
  const { api, emit, flush, navigations } = bootChunkRecovery();
  const error = new Error("A dependency shared by the Agent and a required page failed");
  emit(error);
  api.ignoreOptional(error);
  const reload = api.expectReload(error);
  flush();
  assert.equal(await reload, true);
  assert.equal(navigations.length, 1);
});

test("a required chunk failure returns to normal error handling when recovery cannot write session storage", async () => {
  const { api, emit, flush, navigations } = bootChunkRecovery(false);
  const error = new Error("Failed loading a required chunk");
  emit(error);
  const reload = api.expectReload(error);
  flush();
  assert.equal(await reload, false);
  assert.deepEqual(navigations, []);
});

test("the admin container does not cache a missing hashed asset", () => {
  const nginx = readFileSync(new URL("deploy/container/admin/default.conf.template", root), "utf8");
  assert.match(nginx, /try_files \$uri @missing_asset;/);
  assert.match(nginx, /add_header Cache-Control "no-store" always;/);
  assert.match(nginx, /add_header CDN-Cache-Control "no-store" always;/);
  assert.match(nginx, /add_header Cache-Control "public, max-age=31536000, immutable";/);
  assert.match(nginx, /add_header Cache-Control "no-cache" always;/);
});
