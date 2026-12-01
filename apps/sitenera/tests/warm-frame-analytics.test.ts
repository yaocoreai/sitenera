import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { JSDOM } from "jsdom";
import { visitWarmFrame } from "../../admin/src/features/cms/warm/visit-frame.ts";
import { initDocumentClient } from "@platform/theme/document-client.ts";
import { analyticsConsentCookie } from "@platform/theme/analytics-consent.ts";
import { mountVisitorAnalytics } from "@platform/theme/analytics-client.ts";
import { analyticsSessionStorageKey } from "@platform/theme/analytics/session.ts";
import { activateDocumentVisitConsent } from "@platform/theme/consent/visit.client.ts";
import { documentCachePaths, shouldReadDocumentCache } from "@platform/theme/document-cache.ts";

test("the shared document consults geography only when current consent cookies do not already grant analytics", async () => {
  const original = { window: globalThis.window, document: globalThis.document, CustomEvent: globalThis.CustomEvent, fetch: globalThis.fetch };
  for (const [choice, analytics, expectedRequests] of [
    ["all.4", analyticsConsentCookie(4, true), 0],
    ["custom.4.analytics+marketing", analyticsConsentCookie(4, true), 0],
    ["all.3", analyticsConsentCookie(3, true), 1],
    ["all.4", analyticsConsentCookie(4, false), 1],
    ["all.4", "", 1],
    ["necessary.4", analyticsConsentCookie(4, false), 1],
    ["", "", 1],
  ] as const) {
    const browser = new JSDOM('<html data-consent-version="4"><dialog data-cms-consent-mode="opt-in"></dialog></html>', {
      url: "https://example.com/ja-jp",
    });
    const requests: string[] = [];
    browser.window.document.cookie = `cms-consent=${choice}`;
    if (analytics) browser.window.document.cookie = `wu_consent=${analytics}`;
    Object.assign(globalThis, {
      window: browser.window, document: browser.window.document, CustomEvent: browser.window.CustomEvent,
      fetch: async (url: string) => {
        requests.push(url);
        return Response.json({ mode: "opt-in" });
      },
    });
    try {
      const resolved = await activateDocumentVisitConsent(document.documentElement);
      assert.deepEqual(requests, expectedRequests ? ["/_/public/visit-consent?version=4"] : []);
      assert.equal(resolved?.analytics, "required");
      if (!expectedRequests) {
        assert.equal(resolved?.consent.mode.analytics_storage, "granted");
        assert.equal(document.querySelector("dialog")?.open, false);
      }
      if (!choice || choice === "all.3") assert.equal(document.querySelector("dialog")?.open, true);
    } finally {
      Object.assign(globalThis, original);
      browser.window.close();
    }
  }
});

test("the warm iframe uses the same document request and skips analytics before reading cookies", { timeout: 8_000 }, async (context) => {
  const original = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch };
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? "");
    response.end("document");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const target = `${origin}/products?page=2`;
  const admin = new JSDOM("", { url: `${origin}/admin` });
  const visitor = new JSDOM('<html data-analytics-enabled="1" data-analytics-consent="exempt"></html>', { url: target });
  const events: string[] = [];
  const submissions: string[] = [];
  const initialCollection = Promise.withResolvers<void>();
  let cookieReads = 0;

  try {
    Object.assign(globalThis, { window: admin.window, document: admin.window.document });
    const visit = visitWarmFrame(target, new AbortController().signal);
    const frame = document.querySelector("iframe");
    assert.ok(frame);
    assert.equal(frame.src, `${target}#sitenera-warm`);
    assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
    const framed = new URL(frame.src);
    const normal = new URL(target);
    assert.equal(shouldReadDocumentCache(framed), true);
    assert.deepEqual(documentCachePaths(framed.pathname, framed.search), documentCachePaths(normal.pathname, normal.search));
    await fetch(frame.src);
    await fetch(target);
    assert.deepEqual(requests, ["/products?page=2", "/products?page=2"]);
    frame.dispatchEvent(new admin.window.Event("load"));
    assert.equal(await visit, null);

    const publicWindow = visitor.window;
    const cookie = Object.getOwnPropertyDescriptor(publicWindow.Document.prototype, "cookie")!;
    Object.defineProperty(publicWindow.document, "cookie", {
      get() {
        cookieReads++;
        return cookie.get!.call(publicWindow.document);
      },
    });
    Object.defineProperty(publicWindow, "cms", { value: { event: (name: string) => events.push(name) } });
    Object.assign(globalThis, {
      document: publicWindow.document,
      fetch: async (url: string, input: RequestInit) => {
        assert.equal(url, "/_/public/analytics/collect");
        submissions.push(String(input.body));
        initialCollection.resolve();
        return Response.json({
          data: { sessionStartDay: "2026-11-27", sessionStartedAt: 1795737600000, channel: "organic-search" },
          error: null,
          meta: { requestId: "analytics-test" },
        });
      },
    });
    const embedded = Object.create(publicWindow, { parent: { value: {} } });
    publicWindow.location.hash = "sitenera-warm";
    Object.assign(globalThis, { window: embedded });
    initDocumentClient();
    assert.equal(cookieReads, 0);
    assert.deepEqual(events, []);
    assert.deepEqual(submissions, []);

    Object.assign(globalThis, { window: publicWindow });
    initDocumentClient();
    assert.equal(cookieReads, 1);
    assert.deepEqual(events, ["page_view"]);
    await initialCollection.promise;
    assert.equal(submissions.length, 1);
    assert.equal(JSON.parse(submissions[0]!).pageSequence, 1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(publicWindow.localStorage.length, 1);
    const session = JSON.parse(publicWindow.localStorage.getItem(publicWindow.localStorage.key(0)!)!);
    assert.equal(session.sessionStartDay, "2026-11-27");
    assert.equal(session.sessionStartedAt, 1795737600000);
    assert.equal(session.channel, "organic-search");
  } finally {
    mountVisitorAnalytics(false);
    Object.assign(globalThis, original);
    visitor.window.close();
    admin.window.close();
  }
});

test("denying analytics while the collector loads prevents collection and clears the session", async () => {
  const original = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch };
  const browser = new JSDOM("", { url: "https://example.com/ja-jp" });
  let requests = 0;
  try {
    Object.assign(globalThis, {
      window: browser.window,
      document: browser.window.document,
      fetch: async () => {
        requests++;
        return Response.json({});
      },
    });
    window.localStorage.setItem(analyticsSessionStorageKey, "previous session");
    const pending = mountVisitorAnalytics(true);
    assert.ok(pending);
    mountVisitorAnalytics(false);
    await pending;
    assert.equal(requests, 0);
    assert.equal(window.localStorage.getItem(analyticsSessionStorageKey), null);
  } finally {
    mountVisitorAnalytics(false);
    Object.assign(globalThis, original);
    browser.window.close();
  }
});
