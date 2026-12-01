import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { adaptPublicPayload } from "@platform/theme/adapt.ts";
import { slotInstances } from "@platform/theme/slots.ts";
import { themePreviewContext, themePreviewEnvironmentAttributes } from "@platform/theme/surface.ts";
import { concealDocumentHeaders, concealedRequestUrl, themeErrorInput, themeErrorRequest } from "@platform/theme/visitor.ts";

describe("concealed theme errors", () => {
  it("keeps a public error payload for the theme error page", () => {
    const error = { kind: "error" as const, status: 503, reason: "site-disabled", cache: { mode: "skip" as const, tags: [] } };
    assert.equal(themeErrorInput(error), error);
  });

  it("drops service error responses, redirects, and other page results", () => {
    const response = themeErrorInput(new Response(JSON.stringify({ error: { code: "cms_page_invalid" } }), {
      status: 400,
      headers: { "content-type": "application/json" },
    }));
    const redirect = themeErrorInput({ kind: "redirect", status: 301, cache: { mode: "public", tags: [] } } as never);
    assert.equal(response.kind, "error");
    assert.equal("status" in response ? response.status : 0, 404);
    assert.equal(redirect.kind, "error");
  });

  it("omits the editor ticket from links on a concealed error page", () => {
    const preview = new URL("https://site.example/_preview_?ticket=secret&page=2");
    const hidden = concealedRequestUrl(preview, { kind: "error" });
    assert.equal(hidden.pathname, "/_preview_");
    assert.equal(hidden.search, "?page=2");
    assert.equal(concealedRequestUrl(new URL("https://site.example/_setting_?ticket=secret"), { kind: "error" }).search, "");
    assert.equal(concealedRequestUrl(preview, { kind: "error", preview: true }).search, "?ticket=secret&page=2");
    assert.equal(concealedRequestUrl(new URL("https://site.example/products?ticket=secret&page=2"), { kind: "page" }).search, "?ticket=secret&page=2");
  });

  it("does not keep the editor ticket on the rendered error request", () => {
    const request = themeErrorRequest(new Request("https://site.example/_preview_?ticket=secret&type=page"));
    const url = new URL(request.url);
    assert.equal(url.pathname, "/_preview_");
    assert.equal(url.search, "");
  });

  it("stores nothing and removes internal cache headers", () => {
    const headers = new Headers({
      "cache-control": "public, max-age=60",
      "x-cms-document-cache": "public",
      "x-cms-consent-vary": "opt-in|.",
      "x-cms-consent-mode": "opt-in",
      "cache-tag": "cms:site:1",
      "surrogate-key": "cms:site:1",
      "cloudflare-cdn-cache-control": "public, max-age=300",
    });
    concealDocumentHeaders(headers);
    assert.equal(headers.get("cache-control"), "no-store");
    assert.equal(headers.get("x-cms-document-cache"), null);
    assert.equal(headers.get("x-cms-consent-vary"), null);
    assert.equal(headers.get("x-cms-consent-mode"), null);
    assert.equal(headers.get("cache-tag"), null);
    assert.equal(headers.get("surrogate-key"), null);
    assert.equal(headers.get("cloudflare-cdn-cache-control"), null);
  });

  it("keeps layout and template slots from the cms error document", () => {
    const adapted = adaptPublicPayload({
      kind: "error",
      status: 404,
      reason: "no-page",
      cache: "public",
      siteId: "11111111-1111-4111-8111-111111111111",
      locale: "en",
      themeId: "theme-1",
      templateKey: "error",
      consent: false,
      layout: {
        settings: { brand: "Widget" },
        slots: { header: [{ key: "header", settings: { wordmark: "Widget" } }], footer: [{ key: "footer", settings: {} }] },
      },
      template: {
        settings: { notFoundTitle: "Missing" },
        slots: { "error.top": [{ key: "rich-text", settings: { body: "Gone" } }] },
      },
      fields: { site: { title: "Widget site" } },
      injections: [{ snippets: [{ placement: "head-end", code: "<meta name=\"site\" content=\"widget\">" }] }],
    } as never, new URL("https://blog.example/_setting_"));
    assert.equal(adapted.kind, "error");
    if (adapted.kind !== "error") return;
    const header = slotInstances(adapted.theme, "header", []);
    const footer = slotInstances(adapted.theme, "footer", []);
    const main = slotInstances(adapted.template, "error.top", []);
    assert.equal(header[0]?.key, "header");
    assert.equal(header[0]?.setting.wordmark, "Widget");
    assert.equal(footer[0]?.key, "footer");
    assert.equal(main[0]?.key, "rich-text");
    assert.equal(main[0]?.setting.body, "Gone");
    assert.equal(adapted.theme?.setting.brand, "Widget");
    assert.equal(adapted.template?.setting.notFoundTitle, "Missing");
    assert.equal(adapted.site?.fields?.title, "Widget site");
    assert.equal(adapted.consent, false);
    assert.deepEqual(adapted.injections, [{ snippets: [{ placement: "head-end", code: "<meta name=\"site\" content=\"widget\">" }] }]);
    assert.deepEqual(adapted.entry, { id: "", fields: {} });
    assert.deepEqual(adapted.module, { id: "", key: "", name: "", routePrefix: "", fields: {} });
    assert.deepEqual(adapted.modules, []);
    assert.equal(adapted.page?.id, "");
    assert.equal(adapted.page?.routePath, "/_setting_");
    const previewRoute = adaptPublicPayload({
      kind: "error",
      status: 404,
      reason: "no-page",
      cache: "no-store",
      siteId: "11111111-1111-4111-8111-111111111111",
      locale: "zh-cn",
      localePrefixed: true,
      path: "/missing",
    }, new URL("https://blog.example/_preview_?ticket=secret"));
    assert.equal(previewRoute.kind, "error");
    if (previewRoute.kind === "error") {
      assert.equal(previewRoute.route?.path, "/missing");
      assert.equal(previewRoute.page?.routePath, "/missing");
      assert.equal(previewRoute.route?.canonical, "https://blog.example/zh-cn/missing");
    }
    assert.equal(adapted.page?.templateKey, "error");
    assert.equal(adapted.page?.instanceKey, "error");
    assert.equal(adapted.parentEntry, null);
    assert.equal(adapted.parentModule, null);
    assert.deepEqual(adapted.refs, {});
  });



  it("sends failed settings and preview checks through the theme error page", () => {
    const preview = readFileSync(new URL("../../../packages/platform/theme/pages/_preview_.astro", import.meta.url), "utf8");
    const setting = readFileSync(new URL("../../../packages/platform/theme/pages/_setting_.astro", import.meta.url), "utf8");
    assert.match(preview, /loadThemeError/);
    const sectionUrl = new URL("https://site.example/_preview_?type=section&viewportCategory=tablet");
    assert.deepEqual(themePreviewContext(sectionUrl), { surface: "section", isPreview: false });
    assert.equal(themePreviewEnvironmentAttributes(sectionUrl, {})["data-cms-viewport-category"], undefined);
    assert.match(preview, /const \{ surface \} = themePreviewContext\(url\)/);
    assert.match(preview, /surface === "section"\) \{\s*if \(!await verifyEditorTicket/);
    assert.match(preview, /if \(!sectionKey \|\| !themeCatalog\.sections\.some/);
    assert.match(preview, /if \(!runtime\) await conceal\(\)/);
    assert.match(preview, /errorPreview \? \{ reason: "no-page" \}/);
    assert.match(preview, /previewPagePath\(posted\.path \|\| url\.searchParams\.get\("path"\) \|\| "\/"\)/);
    assert.doesNotMatch(preview, /cms-preview-error/);
    assert.match(setting, /loadThemeError/);
    const visitor = readFileSync(new URL("../../../packages/platform/theme/visitor.ts", import.meta.url), "utf8");
    assert.match(visitor, /reason: "no-page"/);
    assert.match(setting, /themeSettingData\(\)/);
    assert.match(setting, /application\/json/);
    assert.doesNotMatch(preview, /allow: "GET, POST"/);
  });
});
