import assert from "node:assert/strict";
import test from "node:test";

import {
  buildSiteFormValues,
  normalizeSiteFormValues,
  siteLocaleIssue,
  type SiteFormValues,
  type SiteRow,
} from "@admin/features/cms/site/lib/site.ts";

function values(overrides: Partial<SiteFormValues> = {}): SiteFormValues {
  return {
    remark: " Main website ",
    defaultLocale: "en",
    supportedLocales: ["en", "zh-cn"],
    localeRouting: "path",
    defaultCurrency: "USD",
    status: "active",
    ...overrides,
  };
}

test("saving keeps an unchecked source locale out of supported locales", () => {
  const next = normalizeSiteFormValues(values({ supportedLocales: ["zh-cn"] }));

  assert.deepEqual(next.supportedLocales, ["zh-cn"]);
  assert.equal(next.defaultLocale, "en");
  assert.equal(siteLocaleIssue(next, []), "Supported locales must include the source locale");
});

test("loading a site does not add a missing source locale", () => {
  const form = buildSiteFormValues({
    remark: null,
    defaultLocale: "en-US",
    supportedLocales: ["zh-cn"],
    localeRouting: "path",
    defaultCurrency: "usd",
    status: "active",
  } as SiteRow);

  assert.equal(form.defaultLocale, "en-us");
  assert.deepEqual(form.supportedLocales, ["zh-cn"]);
  assert.equal(siteLocaleIssue(form, []), "Supported locales must include the source locale");
});

test("a selected source locale still requires each domain language", () => {
  const next = normalizeSiteFormValues(values({ defaultLocale: "en-us", supportedLocales: ["en-US"] }));

  assert.deepEqual(next.supportedLocales, ["en-us"]);
  assert.equal(siteLocaleIssue(next, [{ defaultLocale: "fr" }]), "Domain locale must be supported by the site");
});

test("saving accepts supported locales that still include the source locale", () => {
  const next = normalizeSiteFormValues(values({ supportedLocales: ["zh-CN", "en", "en"] }));

  assert.deepEqual(next.supportedLocales, ["zh-cn", "en"]);
  assert.equal(next.remark, "Main website");
  assert.equal(next.defaultCurrency, "usd");
  assert.equal(siteLocaleIssue(next, [{ defaultLocale: "zh-cn" }]), undefined);
});
