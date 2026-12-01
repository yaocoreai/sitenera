import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

import { sceneChecksum, textHash } from "../scripts/i18n/hash.ts";

const syncTestTimeout = 20_000;
const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));
const shell = "admin-ui.app.router";
const page = "admin-ui.features.dashboard.pages.dashboard-page";
const background = Array.from({ length: 81 }, (_, index) => `admin-ui.features.archive.pages.page-${index}`);
const messages = ["Dashboard", "Entry count"];
const backgroundText = "Archive";
const manifest = Object.fromEntries([shell, ...background, page].map((key) => {
  const sources = key === page ? messages : [key === shell ? "Opening the admin console..." : backgroundText];
  const texts = Object.fromEntries(sources.map((message) => [textHash(message), message]));
  return [key, { checksum: sceneChecksum(texts), context: "Admin console", texts }];
}));

async function openTranslationSync(t: TestContext) {
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
    resolve: { alias: { "@admin": adminRoot } },
    plugins: [{
      name: "test-translation-manifest",
      resolveId(id) {
        return id === "virtual:i18n-manifest" ? "\0test-translation-manifest" : undefined;
      },
      load(id) {
        return id === "\0test-translation-manifest" ? `export default ${JSON.stringify(manifest)};` : undefined;
      },
    }],
  });
  let dispose: (() => void) | undefined;
  t.after(async () => {
    dispose?.();
    await server.close();
  });
  const [sync, store] = await Promise.all([
    server.ssrLoadModule("/common/i18n/sync.ts"),
    server.ssrLoadModule("/common/i18n/store.ts"),
  ]);
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const document = Object.assign(new EventTarget(), { hidden: false, documentElement: { lang: "en" } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: document });
  dispose = () => {
    sync.syncTranslations(undefined);
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
    else Reflect.deleteProperty(globalThis, "document");
  };
  return { server, sync, store, document };
}

test("a failed background batch leaves visible scene registration and polling independent", { timeout: syncTestTimeout }, async (t) => {
  const {
    sync: { prioritizeTranslationScene, readSyncStatus, syncTranslations },
    store: { readScene, subscribeTranslations },
  } = await openTranslationSync(t);
  const submitted = Promise.withResolvers<string[]>();
  const releaseSubmit = Promise.withResolvers<void>();
  const shellRead = Promise.withResolvers<string[]>();
  const releaseShell = Promise.withResolvers<void>();
  const backgroundRead = Promise.withResolvers<string[]>();
  const releaseFailure = Promise.withResolvers<void>();
  const laterRead = Promise.withResolvers<void>();
  const releaseLaterRead = Promise.withResolvers<void>();
  const archiveDisplayed = Promise.withResolvers<void>();
  const dashboardCompleted = Promise.withResolvers<void>();
  const last = background.at(-1)!;
  let stopPrioritizing: (() => void) | undefined;
  const stopWatching = subscribeTranslations(() => {
    if (readScene("zh", last)) archiveDisplayed.resolve();
    if (readScene("zh", page)?.texts[textHash(messages[1]!)]) dashboardCompleted.resolve();
  });
  t.after(() => {
    releaseShell.resolve();
    releaseSubmit.resolve();
    releaseFailure.resolve();
    releaseLaterRead.resolve();
    stopPrioritizing?.();
    stopWatching();
  });

  let submissionStarted = false;
  let backgroundFailures = 0;
  let dashboardReads = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const request = JSON.parse(String(options?.body));
    const keys = request.scenes.map((scene: { key: string }) => scene.key);
    if (String(url).endsWith("/scenes")) {
      submissionStarted = true;
      submitted.resolve(keys);
      await releaseSubmit.promise;
      return Response.json({ data: { locale: "zh", submitted: keys.length } });
    }
    if (keys.includes(shell) && dashboardReads === 0) {
      shellRead.resolve(keys);
      await releaseShell.promise;
      return Response.json({ data: { changedSources: [], states: { [shell]: "failed" }, updates: {} } });
    }
    if (keys.includes(page)) {
      if (++dashboardReads > 1) {
        return Response.json({ data: {
          changedSources: [],
          states: { [shell]: "failed" },
          updates: { [page]: { stamp: "2", texts: {
            [textHash(messages[0]!)]: "\u4eea\u8868\u76d8",
            [textHash(messages[1]!)]: "\u6761\u76ee\u6570",
          } } },
        } });
      }
      return Response.json({ data: {
        changedSources: [page],
        states: {},
        updates: { [page]: { stamp: "1", texts: { [textHash(messages[0]!)]: "\u4eea\u8868\u76d8" } } },
      } });
    }
    if (keys.includes(background.at(-2)!)) {
      backgroundFailures += 1;
      backgroundRead.resolve(keys);
      await releaseFailure.promise;
      return Response.json({ error: { code: "unavailable", message: "Catalog batch failed" } }, { status: 503 });
    }
    laterRead.resolve();
    await releaseLaterRead.promise;
    return Response.json({ data: {
      changedSources: [],
      states: {},
      updates: Object.fromEntries(keys.map((key: string) => [key, { stamp: "1", texts: { [textHash(backgroundText)]: "\u5f52\u6863" } }])),
    } });
  });

  syncTranslations("zh");
  assert.deepEqual(await shellRead.promise, [shell]);
  stopPrioritizing = prioritizeTranslationScene(page);
  releaseShell.resolve();
  const backgroundKeys = await backgroundRead.promise;
  assert.ok(submissionStarted, "the visible scene must be submitted before the background batch finishes");
  assert.deepEqual(await submitted.promise, [page]);
  assert.equal(backgroundKeys.length, 80);
  assert.deepEqual(readScene("zh", page)?.texts, { [textHash(messages[0]!)]: "\u4eea\u8868\u76d8" });
  releaseFailure.resolve();
  await laterRead.promise;
  assert.equal(readSyncStatus(), "retrying");
  releaseLaterRead.resolve();
  await archiveDisplayed.promise;
  assert.equal(readScene("zh", last)?.texts[textHash(backgroundText)], "\u5f52\u6863");
  releaseSubmit.resolve();
  await dashboardCompleted.promise;
  assert.equal(readSyncStatus(), "retrying");
  assert.equal(backgroundFailures, 1, "foreground polling must not retry a failed background batch early");
});

test("reports sync unavailable when all catalog batches fail", { timeout: syncTestTimeout }, async (t) => {
  const { sync: { readSyncStatus, subscribeSyncStatus, syncTranslations } } = await openTranslationSync(t);
  let checked = 0;
  const finished = Promise.withResolvers<string>();
  t.after(subscribeSyncStatus(() => {
    if (checked === Object.keys(manifest).length) finished.resolve(readSyncStatus());
  }));
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.ok(String(url).endsWith("/catalog"));
    checked += JSON.parse(String(options?.body)).scenes.length;
    return Response.json({ error: { code: "unavailable", message: "Catalog unavailable" } }, { status: 503 });
  });
  syncTranslations("fr");
  assert.equal(await finished.promise, "unavailable");
});

test("a canceled catalog response cannot trigger unauthorized session recovery", { timeout: syncTestTimeout }, async (t) => {
  const { server } = await openTranslationSync(t);
  const [{ translationApi }, { configureHttpLifecycle }] = await Promise.all([
    server.ssrLoadModule("/api/modules/translation.ts"),
    server.ssrLoadModule("/api/http/lifecycle.ts"),
  ]);
  let unauthorized = 0;
  t.after(configureHttpLifecycle({ onUnauthorized: () => { unauthorized += 1; } }));

  const reading = Promise.withResolvers<void>();
  const releaseBody = Promise.withResolvers<void>();
  t.after(() => releaseBody.resolve());
  t.mock.method(globalThis, "fetch", async () => {
    const response = Response.json({ error: { code: "unauthorized", message: "Unauthorized" } }, { status: 401 });
    const readText = response.text.bind(response);
    response.text = async () => {
      reading.resolve();
      await releaseBody.promise;
      return readText();
    };
    return response;
  });
  const scene = manifest[page]!;
  const input = { locale: "zh", scenes: [{ key: page, checksum: scene.checksum, context: scene.context }] };
  const abort = new AbortController();
  const canceled = assert.rejects(translationApi.catalog(input, { signal: abort.signal }), { name: "AbortError" });
  await reading.promise;
  abort.abort();
  releaseBody.resolve();
  await canceled;
  assert.equal(unauthorized, 0);
  await assert.rejects(translationApi.catalog(input), { status: 401 });
  assert.equal(unauthorized, 1);
});

async function openAppTranslationSync(t: TestContext) {
  const fixture = await openTranslationSync(t);
  const { server } = fixture;
  const [{ startTranslationSync }, { applyAdminSession }, { setLocale }] = await Promise.all([
    server.ssrLoadModule("/app/translation-sync.ts"),
    server.ssrLoadModule("/common/auth/session.ts"),
    server.ssrLoadModule("/common/i18n/locale.ts"),
  ]);
  const network = { onLine: true };
  const window = new EventTarget();
  const globals = { window, navigator: network };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  t.after(() => {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  return { ...fixture, startTranslationSync, applyAdminSession, setLocale, network, window };
}

const session = (id: string, name = "Admin") => ({
  user: { id: "admin", account: "admin", name },
  session: { id, account: "admin", expiresAt: "2030-01-01T00:00:00.000Z", variables: {} },
});

test("restarts translation sync when the authenticated session changes in the same locale", { timeout: syncTestTimeout }, async (t) => {
  const { store, startTranslationSync, applyAdminSession, setLocale } = await openAppTranslationSync(t);
  const oldRequest = Promise.withResolvers<AbortSignal>();
  const releaseOld = Promise.withResolvers<void>();
  const translated = Promise.withResolvers<void>();
  const label = Object.keys(manifest[shell]!.texts)[0]!;
  t.after(() => releaseOld.resolve());
  t.after(store.subscribeTranslations(() => {
    if (store.readScene("zh", shell)?.texts[label] === "\u6b63\u5728\u6253\u5f00\u540e\u53f0") translated.resolve();
  }));

  let first = true;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const keys: string[] = JSON.parse(String(options?.body)).scenes.map(({ key }: { key: string }) => key);
    if (first) {
      first = false;
      oldRequest.resolve(options!.signal!);
      await releaseOld.promise;
    }
    return Response.json({ data: {
      changedSources: [],
      states: Object.fromEntries(keys.map((key) => [key, "failed"])),
      updates: keys.includes(shell) ? { [shell]: { stamp: "1", texts: { [label]: "\u6b63\u5728\u6253\u5f00\u540e\u53f0" } } } : {},
    } });
  });
  setLocale("zh");
  applyAdminSession(session("first", "Admin"));
  startTranslationSync();
  const signal = await oldRequest.promise;
  applyAdminSession(session("first", "Edited name"));
  assert.equal(signal.aborted, false);
  applyAdminSession(session("replacement", "Edited name"));
  assert.equal(signal.aborted, true);
  await translated.promise;
});

test("uses cached translations while offline and resumes after reconnecting", { timeout: syncTestTimeout }, async (t) => {
  const { sync, store, startTranslationSync, applyAdminSession, setLocale, network, window, document } = await openAppTranslationSync(t);
  const label = Object.keys(manifest[shell]!.texts)[0]!;
  const translated = Promise.withResolvers<void>();
  const cached = Promise.withResolvers<void>();
  let reads = 0;
  store.applyScenes("zh", { [shell]: { stamp: "cached", texts: { [label]: "\u7f13\u5b58\u7684\u6807\u9898" } } });
  t.after(store.subscribeTranslations(() => {
    const value = store.lookup("zh", shell, label);
    if (value === "\u7f13\u5b58\u7684\u6807\u9898") cached.resolve();
    if (value === "\u66f4\u65b0\u540e\u7684\u6807\u9898") translated.resolve();
  }));
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    reads += 1;
    const keys: string[] = JSON.parse(String(options?.body)).scenes.map(({ key }: { key: string }) => key);
    return Response.json({ data: {
      changedSources: [],
      states: Object.fromEntries(keys.map((key) => [key, "failed"])),
      updates: keys.includes(shell) ? { [shell]: { stamp: "new", texts: { [label]: "\u66f4\u65b0\u540e\u7684\u6807\u9898" } } } : {},
    } });
  });

  network.onLine = false;
  setLocale("zh");
  applyAdminSession(session("current"));
  startTranslationSync();
  await cached.promise;
  assert.equal(reads, 0);
  assert.equal(sync.readSyncStatus(), "offline");

  document.hidden = true;
  network.onLine = true;
  window.dispatchEvent(new Event("online"));
  assert.equal(reads, 0);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  await translated.promise;
  assert.ok(reads > 0);
});

test("reconnect starts a new round without waiting for a stalled catalog request", { timeout: syncTestTimeout }, async (t) => {
  const { store, startTranslationSync, applyAdminSession, setLocale, window } = await openAppTranslationSync(t);
  const label = Object.keys(manifest[shell]!.texts)[0]!;
  const oldRequest = Promise.withResolvers<AbortSignal>();
  const releaseOld = Promise.withResolvers<void>();
  const translated = Promise.withResolvers<void>();
  t.after(() => releaseOld.resolve());
  t.after(store.subscribeTranslations(() => {
    if (store.lookup("zh", shell, label) === "\u5df2\u6062\u590d") translated.resolve();
  }));

  let first = true;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const keys: string[] = JSON.parse(String(options?.body)).scenes.map(({ key }: { key: string }) => key);
    if (first) {
      first = false;
      oldRequest.resolve(options!.signal!);
      await releaseOld.promise;
      return Response.json({ error: { code: "unavailable", message: "Old connection stalled" } }, { status: 503 });
    }
    return Response.json({ data: {
      changedSources: [],
      states: Object.fromEntries(keys.map((key) => [key, "failed"])),
      updates: keys.includes(shell) ? { [shell]: { stamp: "online", texts: { [label]: "\u5df2\u6062\u590d" } } } : {},
    } });
  });

  setLocale("zh");
  applyAdminSession(session("current"));
  startTranslationSync();
  const signal = await oldRequest.promise;
  window.dispatchEvent(new Event("online"));
  assert.equal(signal.aborted, true);
  await translated.promise;
});

function mockTranslationStorage(t: TestContext) {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  return storage;
}

test("observes the language preference written by another tab without writing it back", { timeout: syncTestTimeout }, async (t) => {
  const { server, startTranslationSync, setLocale, document, window } = await openAppTranslationSync(t);
  const [{ getLocale }, { localeStorageKey }] = await Promise.all([
    server.ssrLoadModule("/common/i18n/locale.ts"),
    server.ssrLoadModule("/common/i18n/locale-config.ts"),
  ]);
  const storage = mockTranslationStorage(t);
  const writes = t.mock.method(storage, "setItem");
  setLocale("en");
  startTranslationSync();
  storage.setItem(localeStorageKey, "ja");
  window.dispatchEvent(Object.assign(new Event("storage"), { key: localeStorageKey, storageArea: storage, newValue: "ja" }));
  assert.equal(getLocale(), "ja");
  assert.equal(document.documentElement.lang, "ja");
  assert.equal(writes.mock.callCount(), 2);

  storage.setItem(localeStorageKey, "zh");
  window.dispatchEvent(Object.assign(new Event("storage"), { key: localeStorageKey, storageArea: storage, newValue: "ja" }));
  assert.equal(getLocale(), "zh");
  assert.equal(writes.mock.callCount(), 3);
});

test("a cache write preserves another tab's updates to other scenes and newer revisions", { timeout: syncTestTimeout }, async (t) => {
  const { server, store } = await openTranslationSync(t);
  const { SERVICE_ORIGIN } = await server.ssrLoadModule("/api/http/origin.ts");
  const storage = mockTranslationStorage(t);
  const key = `sitenera-admin-i18n-scenes:${SERVICE_ORIGIN}:zh`;
  const record = (revision: number, label: string) => ({
    stamp: `${revision}:2026-11-20T00:00:0${revision}.000Z`,
    texts: { label },
  });
  const before = record(1, "old");
  const local = record(2, "local edit");
  const remote = record(3, "other tab");
  const other = background[0]!;
  storage.setItem(key, JSON.stringify({ [shell]: before, [page]: before }));
  store.readCache("zh");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  store.applyScenes("zh", { [shell]: local, [page]: local });
  storage.setItem(key, JSON.stringify({ [shell]: before, [page]: remote, [other]: remote }));
  t.mock.timers.tick(1000);
  assert.deepEqual(JSON.parse(storage.getItem(key)!), { [shell]: local, [page]: remote, [other]: remote });

  storage.setItem(key, "corrupt");
  store.applyScenes("zh", { [shell]: remote });
  t.mock.timers.tick(1000);
  assert.deepEqual(JSON.parse(storage.getItem(key)!), { [shell]: remote });
});

test("offline reactivation reads a newer shared cache without losing local revisions", { timeout: syncTestTimeout }, async (t) => {
  const { server, store, startTranslationSync, applyAdminSession, setLocale, network, window } = await openAppTranslationSync(t);
  const { SERVICE_ORIGIN } = await server.ssrLoadModule("/api/http/origin.ts");
  const storage = mockTranslationStorage(t);
  const key = `sitenera-admin-i18n-scenes:${SERVICE_ORIGIN}:zh`;
  const id = Object.keys(manifest[shell]!.texts)[0]!;
  const removed = background[0]!;
  const record = (revision: number, label: string) => ({
    stamp: `${revision}:2026-11-20T00:00:0${revision}.000Z`,
    texts: { [id]: label },
  });
  const original = record(1, "\u6700\u521d\u7684\u7f13\u5b58");
  const newerLocal = record(4, "\u672c\u9875\u6536\u5230\u7684\u65b0\u7248");
  storage.setItem(key, JSON.stringify({ [shell]: original, [page]: original, [removed]: original }));

  const activation = () => {
    const ready = Promise.withResolvers<string | undefined>();
    const unsubscribe = store.subscribeTranslations(() => {
      const label = store.lookup("zh", shell, id);
      if (label !== undefined) ready.resolve(label);
    });
    return ready.promise.finally(unsubscribe);
  };

  network.onLine = false;
  setLocale("zh");
  applyAdminSession(session("current"));
  const first = activation();
  startTranslationSync();
  assert.equal(await first, "\u6700\u521d\u7684\u7f13\u5b58");

  store.applyScenes("zh", { [page]: newerLocal, [removed]: null });
  setLocale("en");
  storage.setItem(key, JSON.stringify({
    [shell]: record(3, "\u53e6\u4e00\u9875\u6536\u5230\u7684\u65b0\u7248"),
    [page]: record(2, "\u8f83\u65e7\u7684\u56de\u590d"),
    [removed]: original,
  }));

  const second = activation();
  setLocale("zh");
  assert.equal(await second, "\u53e6\u4e00\u9875\u6536\u5230\u7684\u65b0\u7248");
  assert.equal(store.lookup("zh", page, id), "\u672c\u9875\u6536\u5230\u7684\u65b0\u7248");
  assert.equal(store.lookup("zh", removed, id), undefined);

  storage.setItem(key, JSON.stringify({ [shell]: record(4, "\u524d\u53f0\u590d\u67e5\u65f6\u6536\u5230\u7684\u65b0\u7248") }));
  const foreground = activation();
  window.dispatchEvent(new Event("focus"));
  assert.equal(await foreground, "\u524d\u53f0\u590d\u67e5\u65f6\u6536\u5230\u7684\u65b0\u7248");
});

test("opening a page interrupts a stalled background catalog read and checks the visible scene first", { timeout: syncTestTimeout }, async (t) => {
  const { sync, store } = await openTranslationSync(t);
  const backgroundRead = Promise.withResolvers<AbortSignal>();
  const resumed = Promise.withResolvers<void>();
  const displayed = Promise.withResolvers<void>();
  const label = textHash(messages[0]!);
  let shellReads = 0;
  let attempts = 0;
  t.after(store.subscribeTranslations(() => {
    if (store.lookup("zh", page, label) === "\u4eea\u8868\u76d8") displayed.resolve();
  }));
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const keys: string[] = JSON.parse(String(options?.body)).scenes.map(({ key }: { key: string }) => key);
    if (keys.includes(shell)) shellReads += 1;
    if (keys.includes(background[0]!)) {
      if (++attempts === 1) {
        const signal = options!.signal!;
        backgroundRead.resolve(signal);
        return await new Promise<Response>((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      resumed.resolve();
    }
    return Response.json({ data: {
      changedSources: [],
      states: Object.fromEntries(keys.map((key) => [key, "failed"])),
      updates: keys.includes(page) ? { [page]: { stamp: "1", texts: { [label]: "\u4eea\u8868\u76d8" } } } : {},
    } });
  });

  sync.syncTranslations("zh");
  const stalled = await backgroundRead.promise;
  t.after(sync.prioritizeTranslationScene(page));
  assert.equal(stalled.aborted, true);
  await displayed.promise;
  await resumed.promise;
  assert.equal(shellReads, 1);
});

test("opening a scene that failed earlier in the same round retries it before remaining background reads", { timeout: syncTestTimeout }, async (t) => {
  const { sync, store } = await openTranslationSync(t);
  const visible = background[0]!;
  const stalled = Promise.withResolvers<void>();
  const nextRead = Promise.withResolvers<string[]>();
  const displayed = Promise.withResolvers<void>();
  let backgroundStarted = false;
  let failed = false;
  t.after(store.subscribeTranslations(() => {
    if (store.readScene("zh", visible)?.texts[textHash(backgroundText)] === "\u5f52\u6863") displayed.resolve();
  }));
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const keys: string[] = JSON.parse(String(options?.body)).scenes.map(({ key }: { key: string }) => key);
    if (backgroundStarted) nextRead.resolve(keys);
    if (!failed && keys.includes(visible)) {
      failed = true;
      return Response.json({ error: { code: "unavailable", message: "Earlier catalog read failed" } }, { status: 503 });
    }
    if (!backgroundStarted && keys.includes(page)) {
      backgroundStarted = true;
      stalled.resolve();
      const signal = options!.signal!;
      return await new Promise<Response>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }
    return Response.json({ data: {
      changedSources: [],
      states: Object.fromEntries(keys.map((key) => [key, "failed"])),
      updates: keys.includes(visible) ? { [visible]: { stamp: "1", texts: { [textHash(backgroundText)]: "\u5f52\u6863" } } } : {},
    } });
  });

  sync.syncTranslations("zh");
  await stalled.promise;
  t.after(sync.prioritizeTranslationScene(visible));
  assert.equal((await nextRead.promise)[0], visible);
  await displayed.promise;
});

test("navigation interrupts the catalog read for a page that was just closed", { timeout: syncTestTimeout }, async (t) => {
  const { sync, store } = await openTranslationSync(t);
  const previous = background[0]!;
  const oldRead = Promise.withResolvers<AbortSignal>();
  const ready = Promise.withResolvers<void>();
  const label = textHash(messages[0]!);
  let first = true;
  t.after(store.subscribeTranslations(() => {
    if (store.lookup("zh", page, label) === "\u4eea\u8868\u76d8") ready.resolve();
  }));
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const keys: string[] = JSON.parse(String(options?.body)).scenes.map(({ key }: { key: string }) => key);
    if (first && keys.includes(previous)) {
      first = false;
      const signal = options!.signal!;
      oldRead.resolve(signal);
      return await new Promise<Response>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }
    return Response.json({ data: {
      changedSources: [],
      states: Object.fromEntries(keys.map((key) => [key, "failed"])),
      updates: keys.includes(page) ? { [page]: { stamp: "1", texts: { [label]: "\u4eea\u8868\u76d8" } } } : {},
    } });
  });

  const leavePrevious = sync.prioritizeTranslationScene(previous);
  t.after(leavePrevious);
  sync.syncTranslations("zh");
  const stalled = await oldRead.promise;
  leavePrevious();
  t.after(sync.prioritizeTranslationScene(page));
  assert.equal(stalled.aborted, true);
  await ready.promise;
});

test("a new page catalog read can finish while an earlier registration is still running", { timeout: syncTestTimeout }, async (t) => {
  const { sync, store } = await openTranslationSync(t);
  const catalogRead = Promise.withResolvers<void>();
  const registration = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const label = textHash(messages[0]!);
  let checked = 0;
  let opened = false;
  let registrations = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { scenes } = JSON.parse(String(options?.body));
    const keys: string[] = scenes.map(({ key }: { key: string }) => key);
    if (String(url).endsWith("/scenes")) {
      registrations += 1;
      registration.resolve(options!.signal!);
      await release.promise;
      return Response.json({ data: { locale: "zh", submitted: keys.length } });
    }
    checked += keys.length;
    if (checked === Object.keys(manifest).length) catalogRead.resolve();
    const states = Object.fromEntries(keys.filter((key) => key !== shell).map((key) => [key, "failed"]));
    return Response.json({ data: {
      changedSources: keys.includes(shell) ? [shell] : [],
      states,
      updates: opened && keys.includes(page) ? { [page]: { stamp: "1", texts: { [label]: "\u4eea\u8868\u76d8" } } } : {},
    } });
  });

  sync.syncTranslations("zh");
  const stalled = await registration.promise;
  await catalogRead.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  opened = true;
  t.after(sync.prioritizeTranslationScene(page));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(store.lookup("zh", page, label), "\u4eea\u8868\u76d8");
  assert.equal(stalled.aborted, false);
  assert.equal(registrations, 1);
});

test("the open page keeps receiving translations while another scene registration is pending", { timeout: syncTestTimeout }, async (t) => {
  const { sync, store } = await openTranslationSync(t);
  const initialCatalog = Promise.withResolvers<void>();
  const registration = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  t.after(sync.prioritizeTranslationScene(page));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const label = textHash(messages[0]!);
  const count = textHash(messages[1]!);
  let checked = 0;
  let registrations = 0;
  const subsequentReads: string[][] = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { scenes } = JSON.parse(String(options?.body));
    const keys: string[] = scenes.map(({ key }: { key: string }) => key);
    if (String(url).endsWith("/scenes")) {
      assert.deepEqual(keys, [shell]);
      registrations += 1;
      registration.resolve(options!.signal!);
      await release.promise;
      return Response.json({ data: { locale: "zh", submitted: keys.length } });
    }
    if (checked >= Object.keys(manifest).length) subsequentReads.push(keys);
    checked += keys.length;
    if (checked === Object.keys(manifest).length) initialCatalog.resolve();
    const states = Object.fromEntries(keys.filter((key) => key !== shell && (key !== page || subsequentReads.length < 2)).map((key) => [
      key,
      key === page ? "running" : "failed",
    ]));
    return Response.json({ data: {
      changedSources: keys.includes(shell) ? [shell] : [],
      states,
      updates: subsequentReads.length && keys.includes(page)
        ? { [page]: { stamp: String(subsequentReads.length), texts: {
          [label]: "\u4eea\u8868\u76d8",
          ...(subsequentReads.length >= 2 ? { [count]: "\u6761\u76ee\u6570" } : {}),
        } } }
        : {},
    } });
  });

  sync.syncTranslations("zh");
  const stalled = await registration.promise;
  await initialCatalog.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  t.mock.timers.tick(2_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(store.lookup("zh", page, label), "\u4eea\u8868\u76d8");
  assert.equal(store.lookup("zh", page, count), undefined);
  t.mock.timers.tick(3_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(store.lookup("zh", page, count), "\u6761\u76ee\u6570");
  t.mock.timers.tick(4_500);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(subsequentReads, [[page], [page]]);
  assert.equal(stalled.aborted, false);
  assert.equal(registrations, 1);
});

test("an incremental poll requests active scenes without re-reading terminal failures", { timeout: syncTestTimeout }, async (t) => {
  const { sync } = await openTranslationSync(t);
  const initialCatalog = Promise.withResolvers<void>();
  const reads: string[][] = [];
  let checked = 0;
  t.after(sync.prioritizeTranslationScene(page));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.ok(String(url).endsWith("/catalog"));
    const { scenes } = JSON.parse(String(options?.body));
    const keys: string[] = scenes.map(({ key }: { key: string }) => key);
    if (checked >= Object.keys(manifest).length) reads.push(keys);
    checked += keys.length;
    if (checked === Object.keys(manifest).length) initialCatalog.resolve();
    return Response.json({ data: {
      changedSources: [],
      states: Object.fromEntries(keys.map((key) => [key, key === page ? "running" : "failed"])),
      updates: {},
    } });
  });

  sync.syncTranslations("zh");
  await initialCatalog.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  t.mock.timers.tick(2_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(reads, [[page]]);
  reads.length = 0;
  sync.refreshTranslationSync();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(reads.flat().sort(), Object.keys(manifest).sort());
});

test("a slow background catalog read does not block successive updates to the open page", { timeout: syncTestTimeout }, async (t) => {
  const { sync, store } = await openTranslationSync(t);
  const backgroundStarted = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  t.after(sync.prioritizeTranslationScene(page));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const label = textHash(messages[0]!);
  const count = textHash(messages[1]!);
  const foregroundPolls: string[][] = [];
  let held = false;
  let backgroundAttempts = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.ok(String(url).endsWith("/catalog"));
    const { scenes } = JSON.parse(String(options?.body));
    const keys: string[] = scenes.map(({ key }: { key: string }) => key);
    if (keys.includes(background[0]!)) {
      backgroundAttempts += 1;
      held = true;
      backgroundStarted.resolve(options!.signal!);
      await release.promise;
      held = false;
    }
    if (held) foregroundPolls.push(keys);
    const polls = foregroundPolls.length;
    return Response.json({ data: {
      changedSources: [],
      states: Object.fromEntries(keys.filter((key) => key !== page || polls < 2)
        .map((key) => [key, key === page ? "running" : "failed"])),
      updates: held && keys.includes(page)
        ? { [page]: { stamp: String(polls), texts: {
          [label]: "\u4eea\u8868\u76d8",
          ...(polls >= 2 ? { [count]: "\u6761\u76ee\u6570" } : {}),
        } } }
        : {},
    } });
  });

  sync.syncTranslations("zh");
  const backgroundSignal = await backgroundStarted.promise;
  t.mock.timers.tick(2_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(store.lookup("zh", page, label), "\u4eea\u8868\u76d8");
  assert.equal(store.lookup("zh", page, count), undefined);
  t.mock.timers.tick(3_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(store.lookup("zh", page, count), "\u6761\u76ee\u6570");
  t.mock.timers.tick(4_500);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(foregroundPolls, [[page], [page]]);
  assert.equal(backgroundSignal.aborted, false);
  assert.equal(backgroundAttempts, 1);
  assert.equal(held, true);
});
