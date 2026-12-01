import assert from "node:assert/strict";
import test from "node:test";
import { previewEditorPath, previewLocalizedPath, themePreviewAddress } from "../src/features/cms/site/lib/locale-path.ts";
import { buildPreviewUrl } from "../../../packages/service/features/cms/site/public-origin.ts";

const domains = [
  { id: "z", host: "zh.example", canonicalPolicy: "independent", defaultLocale: "zh-cn" },
  { id: "a", host: "en.example", canonicalPolicy: "independent", defaultLocale: "en" },
  { id: "alias", host: "alias.example", canonicalPolicy: "alias", defaultLocale: "fr" },
];
const site = { defaultLocale: "en-us", supportedLocales: ["en", "zh-cn", "en-us"] };

test("preview path uses the independent domain the public page reads", () => {
  assert.equal(previewLocalizedPath("/about", "zh-cn", domains, "localhost", site), "/about");
  assert.equal(previewLocalizedPath("/about", "en", domains, "localhost", site), "/en/about");
  assert.equal(previewLocalizedPath("/about", "zh-cn", domains, "zh.example", site), "/about");
  assert.equal(previewLocalizedPath("/about", "en", domains, "ZH.EXAMPLE.", site), "/en/about");
});

test("a preview without a matching host uses the saved domain order", () => {
  const tied = [
    { id: "b", host: "same.example", canonicalPolicy: "independent", defaultLocale: "zh-cn" },
    { id: "a", host: "same.example", canonicalPolicy: "independent", defaultLocale: "en" },
  ];
  assert.equal(previewLocalizedPath("/", "zh-cn", tied, "localhost", site), "/");
  assert.equal(previewLocalizedPath("/", "en", tied, "localhost", site), "/en");
});

test("one theme preview ticket keeps its id while the address follows the page and language", () => {
  const issued = { origin: "http://127.0.0.1:3000", ticket: "ticket-1" };
  const savedOrder = [
    { host: "z.example", canonicalPolicy: "independent", defaultLocale: "en" },
    { host: "a.example", canonicalPolicy: "independent", defaultLocale: "zh-cn" },
  ];
  const regional = { defaultLocale: "en", supportedLocales: ["en", "zh-cn"] };
  assert.equal(themePreviewAddress(issued, "/", "en", { ...regional, domains: savedOrder }), "http://127.0.0.1:3000/?ticket=ticket-1");
  assert.equal(themePreviewAddress(issued, "/about", "zh-cn", { ...regional, domains: savedOrder }), "http://127.0.0.1:3000/zh-cn/about?ticket=ticket-1");
  const published = { origin: "https://z.example", ticket: "ticket-1" };
  assert.equal(themePreviewAddress(published, "/", "zh-cn", { ...regional, domains: savedOrder }), "https://a.example/?ticket=ticket-1");
  assert.equal(themePreviewAddress(published, "/about", undefined, { ...regional, domains: savedOrder }), "https://z.example/about?ticket=ticket-1");
  assert.equal(themePreviewAddress({ origin: "http://z.example:3000", ticket: "ticket-1" }, "/about", "en", { ...regional, domains: savedOrder }), "http://z.example:3000/about?ticket=ticket-1");
});

test("the editor default language uses the site default when the preview domain does not", () => {
  assert.equal(previewEditorPath("/about", "", domains, "localhost", site), "/en-us/about");
  assert.equal(previewEditorPath("/about", "", domains, "zh.example", site), "/en-us/about");
  assert.equal(previewEditorPath("/about", "en", domains, "localhost", site), "/en/about");
  assert.equal(previewEditorPath("/about", "zh-cn", domains, "zh.example", site), "/about");
  const routed = { ...site, localeRouting: "host" as const };
  assert.equal(previewEditorPath("/about", "zh-cn", domains, "localhost", routed), "/about");
  assert.equal(previewEditorPath("/about", "zh-cn", domains, "zh.example", routed), "/about");
  const englishOnly = [{ id: "en", host: "en.example", canonicalPolicy: "independent", defaultLocale: "en-us" }];
  const hostSite = { defaultLocale: "zh-cn", supportedLocales: ["zh-cn", "en-us"], localeRouting: "host" as const };
  assert.equal(previewEditorPath("/about", "zh-cn", englishOnly, "en.example", hostSite), "/zh-cn/about");
  assert.equal(previewEditorPath("/about", "en-us", englishOnly, "en.example", hostSite), "/about");
  assert.equal(themePreviewAddress({ origin: "https://en.example", ticket: "ticket-1" }, "/about", "zh-cn", { ...hostSite, domains: englishOnly }), "https://en.example/zh-cn/about?ticket=ticket-1");
  assert.equal(themePreviewAddress({ origin: "https://en.example", ticket: "ticket-1" }, "/about", "en-us", { ...hostSite, domains: englishOnly }), "https://en.example/about?ticket=ticket-1");
  const path = { defaultLocale: "zh-cn", supportedLocales: ["zh-cn", "en-us"], localeRouting: "path" as const };
  const unsetSource = [
    { host: "en.example", canonicalPolicy: "independent", defaultLocale: "en-us" },
    { host: "cn.example", canonicalPolicy: "independent", defaultLocale: null },
  ];
  assert.equal(themePreviewAddress({ origin: "https://en.example", ticket: "ticket-1" }, "/about", "zh-cn", { ...path, domains: unsetSource }), "https://cn.example/about?ticket=ticket-1");
  assert.equal(buildPreviewUrl({
    mode: "production",
    path: "/about",
    locale: "zh-cn",
    site: path,
    domains: unsetSource,
    ticket: "ticket-1",
  }), "https://cn.example/about?ticket=ticket-1");
});
