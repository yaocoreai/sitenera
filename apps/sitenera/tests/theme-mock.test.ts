import assert from "node:assert/strict";
import test from "node:test";
import { pageSlot } from "@platform/theme/slots.ts";
import { mockAnalytics, mockAsset, mockConsent, mockEntry, mockError, mockFile, mockInjection, mockManifest, mockModule, mockPage, mockRedirect, mockRefEntry, mockReference, mockRefs, mockRobots, mockRoute, mockSection, mockSite, mockSitemap, mockSitemapUrl, mockSnippet, mockTemplate, themeMockKey, themeMockTarget, withMockLocale } from "@sitenera/demo/mock";
import { contentPath, documentLanguage, localeSwitchLabel, marksCurrentPage, switchLocaleHref } from "../../../packages/platform/theme/ui/link.ts";
import { defineMockEntry, defineMockEntryQuery, defineMockImage, defineMockLayout, defineMockPage, defineMockRefs, defineMockSection, defineMockSectionCase, defineMockSite, defineMockTemplate } from "@sitenera/demo/mock";
import { resolveMockSectionIds } from "../../../packages/platform/demo/src/mock/section-ids.ts";

test("mock authoring helpers build entries, media references and section instances", () => {
  const image = defineMockImage({ id: "cover", src: "/assets/cover.webp?version=1", alt: "Cover" });
  const entry = defineMockEntry({ id: "story", title: "Story", image: image.ref, module: "article", path: "/articles/story", fields: { caption: "Caption" } });
  const section = defineMockSection({ key: "banner", settings: { image: image.ref } });
  const layout = defineMockLayout({ slots: { header: [section] } });
  const template = defineMockTemplate({ key: "article", instance: "story-template", slots: { "page.main": [section] } });
  const site = defineMockSite({ locale: "en", title: "Demo", favicon: image.ref, refs: defineMockRefs({ images: [image] }) });
  const page = defineMockPage({ path: "/articles/story", templateKey: "story-template", moduleKey: "article", entry, slots: {
    "page.main": [section, defineMockSection({ key: "banner", id: "paa" })],
    "page.extra": [],
  } });

  assert.equal(image.asset.contentType, "image/webp");
  assert.equal(site.refs?.asset?.image?.[0], image.asset);
  assert.deepEqual(site.site?.fields, { title: "Demo", seo_favicon: image.ref });
  assert.deepEqual(page.entry?.fields, { title: "Story", image: image.ref, caption: "Caption" });
  assert.equal(entry.page?.fullPath, "/articles/story");
  assert.equal(entry.moduleKey, "article");
  assert.deepEqual(layout.slots.header, [{ ...section, id: "laa" }]);
  assert.deepEqual(template.slots["page.main"], [{ ...section, id: "taa" }]);
  assert.deepEqual(page.slots["page.main"]?.map(item => item.id), ["pab", "paa"]);
  assert.deepEqual(page.slots["page.extra"], []);
  assert.equal(section.id, undefined);
  assert.deepEqual(defineMockSectionCase({ key: "banner", name: "empty", label: "Empty", settings: { images: [] } }).setting, { images: [] });
  assert.deepEqual(defineMockPage({ path: "/", templateKey: "home", moduleKey: "page" }).slots, {});
});

test("fixed mock entry queries paginate supplied entries and diagnose unsupported selectors", () => {
  const first = defineMockEntry({ id: "first", title: "First" });
  const second = defineMockEntry({ id: "second", title: "Second" });
  const categoryList = { listKey: "articles-by-category", categoryEntryId: "news" };
  const match = { moduleId: "article", categoryList };
  const query = defineMockEntryQuery({ module: "article", category: { list: categoryList.listKey, entry: categoryList.categoryEntryId }, items: [first, second] });
  assert.deepEqual(query({ ...match, page: 2, pageSize: 1 }), { items: [second], total: 2 });
  assert.deepEqual(query({ ...match, page: 3, pageSize: 1, includeTotal: false }), { items: [], total: 0 });
  assert.equal(query({ moduleId: "article" }), undefined);
  assert.equal(query({ ...match, keyword: "first" }), undefined);
});

test("automatic section IDs avoid explicit IDs across the whole page", () => {
  const layout = defineMockLayout({ slots: { header: [defineMockSection({ key: "header", id: "paa" })] } });
  const template = defineMockTemplate({ key: "home", slots: { "page.main": [defineMockSection({ key: "banner", id: "pab" })] } });
  const page = defineMockPage({ path: "/", templateKey: "home", moduleKey: "page", slots: {
    "page.main": [defineMockSection({ key: "banner" }), defineMockSection({ key: "banner", id: "pab" })],
  } });
  const resolved = resolveMockSectionIds({ layout: layout.slots, template: template.slots, page: page.slots });
  assert.deepEqual(resolved.layout, layout.slots);
  assert.deepEqual(resolved.template, template.slots);
  assert.deepEqual(resolved.page["page.main"], [
    { ...page.slots["page.main"]![0], id: "pac" },
    page.slots["page.main"]![1],
  ]);
  assert.equal(page.slots["page.main"]![0]?.id, "paa");
});

test("theme mock paths use the homepage and template keys", () => {
  assert.equal(documentLanguage({ code: "en-us", og: "en_US" }), "en-US");
  assert.equal(documentLanguage({ code: "zh-cn", og: "zh_CN" }), "zh-CN");
  assert.equal(documentLanguage("zh"), "zh");
  assert.equal(documentLanguage("zh-hant"), "zh-hant");
  assert.equal(documentLanguage({ code: "zh-hant", og: "" }), "zh-hant");
  assert.equal(documentLanguage(undefined), "en");
  assert.equal(contentPath("/zh/article/"), "/zh/article");
  assert.equal(marksCurrentPage("/zh/article/", "/article"), false);
  assert.equal(marksCurrentPage("/article", "/article"), true);
  assert.equal(marksCurrentPage("/en-us/article", "/article"), false);
  assert.equal(contentPath("/en"), "/en");
  assert.equal(contentPath("/en/about"), "/en/about");
  assert.equal(contentPath("/zh?x=1"), "/zh?x=1");
  assert.equal(contentPath("/zh/article?entry=days"), "/zh/article?entry=days");
  assert.equal(switchLocaleHref({
    locale: { code: "zh-cn" },
    site: { defaultLocale: "en", supportedLocales: ["en", "zh-cn"] },
    domain: { defaultLocale: "zh-cn" },
  }, "/about?q=1"), "/en/about?q=1");
  assert.equal(switchLocaleHref({
    locale: { code: "en" },
    site: { defaultLocale: "en", supportedLocales: ["en", "zh-cn"] },
  }, "/about"), "/zh-cn/about");
  assert.equal(switchLocaleHref({ locale: "zh" }, "/article?entry=days"), "/article?entry=days");
  assert.equal(switchLocaleHref({
    locale: { code: "en-us" },
    site: { defaultLocale: "en-us", supportedLocales: ["en-us"] },
  }, "/"), "");
  assert.equal(localeSwitchLabel("EN", "en-us", "zh-cn"), "zh-CN");
  assert.equal(localeSwitchLabel("\u4e2d\u6587", "en", "zh-cn"), "\u4e2d\u6587");
  assert.equal(switchLocaleHref({
    locale: { code: "ja-jp" },
    site: { defaultLocale: "en-us", supportedLocales: ["en-us", "ja-jp", "fr-fr"] },
  }, "/"), "/");
  assert.equal(switchLocaleHref({
    locale: { code: "en-us" },
    origin: "http://en.example",
    site: {
      defaultLocale: "zh-cn",
      supportedLocales: ["zh-cn", "en-us"],
      localeRouting: "host",
      localeHosts: [{ locale: "en-us", host: "en.example" }, { locale: "zh-cn", host: "cn.example" }],
    },
  }, "/about?q=1"), "http://cn.example/about?q=1");
  assert.equal(switchLocaleHref({
    locale: { code: "en-us" },
    origin: "http://127.0.0.1:3000",
    domain: { defaultLocale: "en-us" },
    site: {
      defaultLocale: "zh-cn",
      supportedLocales: ["zh-cn", "en-us"],
      localeRouting: "host",
      localeHosts: [{ locale: "en-us", host: "en.example" }, { locale: "zh-cn", host: "cn.example" }],
    },
  }, "/about?q=1"), "/zh-cn/about?q=1");
  assert.equal(switchLocaleHref({
    locale: { code: "en-us" },
    site: { defaultLocale: "zh-cn", supportedLocales: ["zh-cn", "en-us"], localeRouting: "host" },
  }, "/about"), "");
  const multilingual = {
    locale: "en-us",
    site: { defaultLocale: "en-us", supportedLocales: ["en-us", "zh-cn", "fr-fr"] },
  };
  assert.equal(switchLocaleHref(multilingual, "/about", " FR-fr "), "/fr-fr/about");
  assert.equal(switchLocaleHref(multilingual, "/about", "en-us"), "/about");
  assert.equal(switchLocaleHref(multilingual, "/about", "de-de"), "");
  const prefixes = ["zh"];
  assert.equal(themeMockKey("/"), "index");
  assert.equal(themeMockKey("/article"), "article");
  assert.equal(themeMockKey("/error/"), "error");
  assert.equal(themeMockKey("/zh"), "zh");
  assert.equal(themeMockKey("/zh", prefixes), "index");
  assert.equal(themeMockKey("/zh/article", prefixes), "article");
  assert.equal(themeMockKey("/ZH/error/", prefixes), "error");
  assert.equal(themeMockKey("/article/cost", prefixes), "article/cost");
  assert.equal(themeMockKey("/zh/article/cost", prefixes), "article/cost");
  assert.equal(themeMockKey("/robots.txt"), "robots.txt");
  assert.equal(themeMockKey("/sitemap.xml"), "sitemap.xml");
  assert.equal(themeMockKey("/manifest.webmanifest"), "manifest.webmanifest");
  assert.equal(themeMockKey("/../mock"), undefined);
  assert.equal(themeMockKey("/foo/../bar"), undefined);
});

test("theme mock factories return the public payload kinds", () => {
  const redirect = mockRedirect("/article/cost", 301, { path: "/old", locale: "zh" });
  assert.equal(redirect.kind, "redirect");
  assert.equal(redirect.status, 301);
  if (redirect.kind !== "redirect") throw new Error("expected redirect");
  assert.equal(redirect.route.path, "/old");
  assert.equal(redirect.route.url, "http://localhost/old");
  assert.equal(redirect.route.location, "/article/cost");
  const missing = mockError(404, "no-page", { locale: "zh", path: "/missing" });
  if (missing.kind !== "error") throw new Error("expected error");
  assert.equal(missing.route?.path, "/missing");
  assert.equal(missing.route?.url, "http://localhost/missing");
  assert.equal(mockFile({ path: "/robots.txt", contentType: "text/plain", body: "User-agent: *" }).kind, "file");
  assert.equal(mockRobots("User-agent: *").kind, "robots");
  assert.equal(mockSitemap({ type: "index", urls: ["https://example.com/sitemap.xml"] }).kind, "sitemap");
  assert.equal(mockManifest({ path: "/manifest.webmanifest", contentType: "application/manifest+json", document: { name: "Studio" } }).kind, "manifest");
  assert.equal(mockError(503, "disabled").status, 503);
  assert.equal("site" in mockError(404, "no-domain"), false);
  const known = mockError(503, "site-disabled", { locale: "zh" });
  assert.equal(known.analytics?.enabled, false);
  assert.equal(known.consent && typeof known.consent === "object" && "version" in known.consent ? known.consent.version : undefined, 1);
  const page = mockPage({
    path: "/",
    site: { fields: { title: "\u5de5\u4f5c\u5ba4" } },
    module: { key: "page", routePrefix: "" },
    entry: { fields: { title: "\u9996\u9875" } },
    page: { slots: { "page.main": [{ key: "home-hero", setting: { h1: "\u7a0b\u5e8f\u5f00\u53d1\u90fd\u505a" } }] } },
  });
  assert.equal(page.kind, "page");
  assert.equal(Object.hasOwn(page, "fields"), false);
  assert.equal(page.cache.mode, "skip");
  assert.equal(page.site.id, "mock-site");
  assert.equal(page.site.fields?.title, "\u5de5\u4f5c\u5ba4");
  assert.equal(page.entry.fields.title, "\u9996\u9875");
  assert.equal(page.module.key, "page");
  assert.equal(page.parentModule, null);
  assert.equal(page.parentEntry, null);
  assert.equal(page.locale.code, "zh");
  assert.equal(page.domain.canonicalPolicy, "independent");
  assert.equal(page.page.templateKey, "");
  assert.equal(JSON.stringify(page.theme.messages).includes("\u8df3\u5230\u6b63\u6587"), false);
  const slots = page.page.slots?.["page.main"] as { key: string; setting: { h1: string }; settingBinds: object; messages: object }[];
  assert.equal(slots[0]?.key, "home-hero");
  assert.equal(slots[0]?.setting.h1, "\u7a0b\u5e8f\u5f00\u53d1\u90fd\u505a");
  assert.deepEqual(slots[0]?.settingBinds, {});
  const kept = mockPage({ slot: "page.main", page: { slots: { "page.main": [{ key: "home-hero", setting: { h1: "\u5df2\u6709" } }] } }, sections: [{ key: "home-news" }] });
  const keptSlots = kept.page.slots?.["page.main"] as { setting: { h1: string } }[];
  assert.equal(keptSlots[0]?.setting.h1, "\u5df2\u6709");
  const added = mockPage({ slot: "page.main", page: { id: "page-1" }, sections: [{ key: "home-hero", setting: { h1: "\u8865\u4e0a" } }] });
  const unplaced = mockPage({ sections: [{ key: "home-hero", setting: { h1: "\u4e0d\u653e\u5165\u69fd\u4f4d" } }] });
  assert.equal(unplaced.page.slots, undefined);
  const addedSlots = added.page.slots?.["page.main"] as { setting: { h1: string } }[];
  assert.equal(addedSlots[0]?.setting.h1, "\u8865\u4e0a");
  assert.equal(added.page.id, "page-1");
  assert.equal(Object.hasOwn(added.page, "title"), false);
  assert.deepEqual(themeMockTarget("/zh/article"), { key: "zh/article", contentPath: "/zh/article", localePrefixed: false, locale: "", search: "" });
  assert.deepEqual(themeMockTarget("/zh/article", ["zh"]), { key: "article", contentPath: "/article", localePrefixed: true, locale: "zh", search: "" });
  assert.deepEqual(themeMockTarget("/zh-hant/article", ["zh-hant"]), { key: "article", contentPath: "/article", localePrefixed: true, locale: "zh-hant", search: "" });
  assert.deepEqual(themeMockTarget("/article?entry=days"), { key: "article", contentPath: "/article", localePrefixed: false, locale: "", search: "?entry=days" });
  assert.equal(themeMockTarget("/")?.localePrefixed, false);
  const errorTarget = { key: "error", contentPath: "/error", localePrefixed: false, locale: "", search: "" } as const;
  const errorPage = withMockLocale(mockError(503, "site-disabled", { locale: "zh" }), errorTarget);
  if (errorPage.kind !== "error") throw new Error("expected error");
  assert.equal(errorPage.route?.path, "/error");
  assert.equal(errorPage.route?.url, "http://localhost/error");
  assert.equal(errorPage.route?.canonical, "http://localhost/error");
  const prefixedError = withMockLocale(mockError(503, "site-disabled", { locale: "zh" }), { key: "error", contentPath: "/error", localePrefixed: true, locale: "zh", search: "?x=1" });
  if (prefixedError.kind !== "error") throw new Error("expected error");
  assert.equal(prefixedError.route?.path, "/error");
  assert.equal(prefixedError.route?.url, "http://localhost/zh/error");
  assert.equal(prefixedError.locale?.prefixed, true);
  assert.deepEqual(prefixedError.route?.query, { x: "1" });
  assert.equal(withMockLocale(mockError(404, "no-domain"), errorTarget).route, undefined);
  const articleRedirect = mockRedirect("/article/cost?x=1", 302, { locale: "zh-cn", path: "/article" });
  const prefixedRedirect = withMockLocale(articleRedirect, { key: "article", contentPath: "/article", localePrefixed: true, locale: "zh", search: "?x=1" }, "http://localhost:3000");
  if (prefixedRedirect.kind !== "redirect") throw new Error("expected redirect");
  assert.equal(prefixedRedirect.route.path, "/article");
  assert.equal(prefixedRedirect.route.baseUrl, "http://localhost:3000");
  assert.equal(prefixedRedirect.route.url, "http://localhost:3000/zh/article");
  assert.equal(prefixedRedirect.route.canonical, "http://localhost:3000/zh/article");
  assert.equal(prefixedRedirect.route.location, "/article/cost?x=1");
  assert.equal(prefixedRedirect.domain?.host, "localhost");
  assert.deepEqual(prefixedRedirect.route.query, { x: "1" });
  const ported = withMockLocale(page, { key: "index", contentPath: "/", localePrefixed: false, locale: "", search: "" }, "http://127.0.0.1:3000");
  if (ported.kind !== "page") throw new Error("expected page");
  assert.equal(ported.route.baseUrl, "http://127.0.0.1:3000");
  assert.equal(ported.route.url, "http://127.0.0.1:3000/");
  assert.equal(ported.domain.host, "127.0.0.1");
  assert.equal(withMockLocale(page, { key: "index", contentPath: "/", localePrefixed: false, locale: "", search: "" }, "javascript:alert(1)").route?.baseUrl, "http://localhost");
  const prefixed = withMockLocale(page, { key: "index", contentPath: "/", localePrefixed: true, locale: "zh", search: "?utm=1" });
  if (prefixed.kind !== "page") throw new Error("expected page");
  assert.equal(prefixed.route.path, "/");
  assert.equal(prefixed.route.url, "http://localhost/zh");
  assert.equal(prefixed.route.canonical, "http://localhost/zh");
  assert.deepEqual(prefixed.route.query, { utm: "1" });
  assert.equal(prefixed.locale.prefixed, true);
});

test("contract mock helpers build a page payload", () => {
  assert.deepEqual(mockRefs(), {});
  assert.deepEqual(mockRefEntry("article", "cost", { title: "\u5f00\u53d1\u6210\u672c\u4e3a\u4ec0\u4e48\u516c\u5f00" }), {
    id: "cost",
    moduleKey: "article",
    fields: { title: "\u5f00\u53d1\u6210\u672c\u4e3a\u4ec0\u4e48\u516c\u5f00" },
  });
  assert.equal(mockRefEntry("article", "cost", {}, "/article").path, "/article");
  const image = mockAsset("icon", "/icon.png", { alt: "\u6807", contentType: "image/png", width: 32, height: 32 });
  assert.deepEqual(image.delivery, { type: "file", url: "/icon.png" });
  assert.deepEqual(Object.keys(mockRefs({ image: [image], module: { article: [] } })), ["asset"]);
  const route = mockRoute("/article", { baseUrl: "https://example.com", locale: "zh", prefixed: true, query: { entry: "cost" } });
  assert.equal(route.path, "/article");
  assert.equal(route.url, "https://example.com/zh/article");
  assert.deepEqual(route.query, { entry: "cost" });
  const page = mockPage({
    route,
    site: mockSite({ title: "\u7ad9\u70b9" }),
    module: mockModule("article", { name: "Article", routePrefix: "/article" }),
    entry: mockEntry({ title: "\u5f00\u53d1\u6210\u672c\u4e3a\u4ec0\u4e48\u516c\u5f00" }, { id: "cost" }),
    template: mockTemplate("article.default", { setting: { backLabel: "\u65b0\u95fb" } }),
    slots: { "page.main": [mockSection("article-body")] },
  });
  assert.equal(Object.hasOwn(page, "fields"), false);
  assert.equal(page.site.fields?.title, "\u7ad9\u70b9");
  assert.equal(page.module.key, "article");
  assert.equal(page.module.routePrefix, "/article");
  assert.equal(page.entry.id, "cost");
  assert.equal(page.entry.fields.title, "\u5f00\u53d1\u6210\u672c\u4e3a\u4ec0\u4e48\u516c\u5f00");
  assert.equal(page.parentModule, null);
  assert.equal(page.page.routePath, "/article");
  assert.equal(page.page.templateKey, "article.default");
  assert.equal(page.template.setting.backLabel, "\u65b0\u95fb");
  assert.equal(page.route.canonical, "https://example.com/zh/article");
  const section = page.page.slots?.["page.main"]?.[0] as { key: string; settingBinds: object; messages: object };
  assert.equal(section.key, "article-body");
  assert.deepEqual(section.settingBinds, {});
  assert.deepEqual(section.messages, {});
  assert.deepEqual(mockAnalytics(), { enabled: false, consent: "required" });
  const consent = mockConsent({
    maxAgeDays: 180,
    consentPolicy: mockReference("module.page", "policy"),
  });
  assert.equal(consent.version, 1);
  assert.equal(consent.cookiePolicy, null);
  const injection = mockInjection("inject-1", { snippets: [mockSnippet("head-end", "<script></script>")], requiredConsent: ["analytics"] });
  assert.equal(injection.snippets[0]?.placement, "head-end");
  assert.equal(injection.sortOrder, 0);
  const listed = mockSitemapUrl("https://example.com/article/cost", {
    lastmod: "2026-10-01T00:00:00.000Z",
    alternates: [{ hreflang: "zh-cn", href: "https://example.com/article/cost" }],
  });
  const sitemap = mockSitemap({ type: "urlset", urls: [listed] });
  if (sitemap.kind !== "sitemap") throw new Error("expected sitemap");
  assert.equal(sitemap.document.type, "urlset");
});


test("an explicit empty mock page slot overrides template content", () => {
  const template = mockTemplate("plan-a", { slots: { "page.main": [mockSection("divider")] } });
  const inherited = mockPage({ template });
  const empty = mockPage({ template, slots: { "page.main": [] } });
  assert.deepEqual(pageSlot(inherited.template, inherited.page, "page.main", []).map(section => section.key), ["divider"]);
  assert.deepEqual(pageSlot(empty.template, empty.page, "page.main", []), []);
});
