import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));

test("translation controls resolve shared cached records, source changes, failures and missing sources", async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let source = {
    key: "cms.site.consent",
    groupKey: "site",
    sourceLocale: "en",
    version: 1,
    source: { title: "Consent" },
    targets: 1,
    translated: 1,
    expired: 0,
    untranslated: 0,
    locales: [{ locale: "zh-cn", status: "translated", origin: "translated", sourceVersion: 1, translating: false }],
  };
  let recordsError = false;
  let missing = false;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/read-source")) {
      return missing
        ? Response.json({ error: { code: "translation_not_found", message: "Missing" } }, { status: 404 })
        : Response.json({ data: source });
    }
    if (url.pathname.endsWith("/list")) {
      return recordsError
        ? Response.json({ error: { code: "failed", message: "Records failed" } }, { status: 500 })
        : Response.json({ data: { items: [], pageCount: 1 } });
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
    resolve: { alias: { "@admin": adminRoot } },
    esbuild: { jsx: "automatic" },
    define: { "import.meta.env.SERVICE_ORIGINS": JSON.stringify("http://localhost:3000") },
    plugins: [{
      name: "test-translation-view",
      enforce: "pre",
      load(id) {
        if (id.endsWith("/translation-sheet.tsx")) return `
          import React from 'react';
          export function TranslationSheet({open, onOpenChange, saved}) {
            return open ? React.createElement('div', {id: 'review'},
              React.createElement('span', {id: 'status'},
                saved.pending ? 'pending' : saved.error || saved.sourceLocale || 'missing'),
              React.createElement('button', {id: 'close', onClick: () => onOpenChange(false)}, 'close')) : null;
          }
        `;
        if (id.endsWith("/ui/button.tsx")) return `
          import React from 'react';
          export function Button({children, variant, size, ...props}) {
            return React.createElement('button', props, children);
          }
        `;
      },
    }],
  });
  const root = createRoot(document.getElementById("root"));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    }
  };
  const click = async (selector) => {
    await act(async () => document.querySelector(selector).click());
    await settle();
  };
  const status = () => document.querySelector("#status").textContent;
  const refresh = async () => {
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["internal", "translation", "control", "cms.site.consent"] });
    });
    await settle();
  };
  try {
    const { TranslationControl } = await server.ssrLoadModule("/features/internal/translation/components/translation-control.tsx");
    const renderControl = async (key) => {
      await act(async () => root.render(React.createElement(QueryClientProvider, { client },
        React.createElement(TranslationControl, { key, translationKey: "cms.site.consent", size: "icon" }))));
      await settle();
    };
    await renderControl("first");
    assert.equal(document.querySelector("button").textContent, "");
    await click("button");
    assert.equal(status(), "en");
    await click("#close");

    await renderControl("second");
    await click("button");
    assert.equal(status(), "en", "cached successful records must not stay pending");

    source = { ...source, version: 2 };
    recordsError = true;
    await refresh();
    assert.equal(status(), "Records failed");

    recordsError = false;
    source = { ...source, version: 3 };
    await refresh();
    assert.equal(status(), "en", "source changes must load the matching records");

    source = {
      ...source,
      version: 4,
      targets: 2,
      translated: 0,
      expired: 0,
      untranslated: 2,
      locales: [
        { locale: "zh-cn", status: "untranslated", origin: null, sourceVersion: null, translating: false, work: { state: "running", attemptCount: 1, nextAttemptAt: "2000-01-01T00:00:00.000Z", leaseUntil: "2000-01-01T00:00:00.000Z", lastError: null } },
        { locale: "fr", status: "untranslated", origin: null, sourceVersion: null, translating: false, work: { state: "failed", attemptCount: 4, nextAttemptAt: "2000-01-01T00:00:00.000Z", leaseUntil: null, lastError: "down" } },
      ],
    };
    await refresh();
    assert.equal(document.querySelector("button").textContent, "0 / 2");
    assert.match(document.querySelector("button").title, /1 queued/);
    assert.match(document.querySelector("button").title, /1 failed/);
    assert.doesNotMatch(document.querySelector("button").title, /in progress/);

    const { invalidateCmsSiteQueries } = await server.ssrLoadModule("/features/cms/site/site-state.tsx");
    client.setQueryData(["internal", "translation", "progress"], {});
    client.setQueryData(["internal", "translation", "sources"], {});
    source = { ...source, targets: 0, translated: 0, locales: [] };
    await act(async () => { await invalidateCmsSiteQueries(client); });
    await settle();
    assert.equal(status(), "en", "only the source language must not stay loading");
    assert.match(document.querySelector("button").title, /only language/);
    assert.equal(client.getQueryState(["internal", "translation", "progress"]).isInvalidated, true);
    assert.equal(client.getQueryState(["internal", "translation", "sources"]).isInvalidated, true);

    missing = true;
    await refresh();
    assert.equal(status(), "missing");
  } finally {
    await act(async () => root.unmount());
    client.clear();
    await server.close();
    dom.window.close();
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
    globalThis.IS_REACT_ACT_ENVIRONMENT = originalActEnvironment;
  }
});
