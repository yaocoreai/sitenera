import assert from "node:assert/strict";
import test from "node:test";
import { adaptPublicPayload } from "@platform/theme/adapt.ts";
import { presentVisitorPayload } from "@platform/theme/visitor.ts";
import type { PagePayload, PublicRefs } from "@platform/theme/payload.ts";
import { applyPreviewDocuments, mergePreviewRefs, normalizePreviewUpdate } from "@platform/theme/preview-update.ts";
import { pageSlot, slotInstances } from "@platform/theme/slots.ts";
import { resolveThemeTemplateKey } from "@platform/theme/theme-files.ts";
import { useLayout } from "@platform/theme/use.ts";
import { imageField } from "@platform/theme/ui/media.ts";

const addedSection = {
  id: "home-hero-1",
  key: "home-hero",
  settings: { title: "Added" },
  settingBinds: {},
  messages: { title: "Added" },
};
const headerSection = {
  id: "header-1",
  key: "header",
  settings: {},
  settingBinds: {},
  messages: {},
};

test("an added page component survives the editor preview update", () => {
  const posted = normalizePreviewUpdate({
    type: "cms.preview.update",
    version: 1,
    revision: 1,
    target: { type: "template", key: "page" },
    value: {
      route: { path: "/about", query: {} },
      layout: {
        contentJson: {
          settings: { brandName: "Studio" },
          settingBinds: {},
          messages: {},
          slots: { header: [headerSection] },
        },
      },
      template: {
        templateKey: "page.default",
        contentJson: { settings: {}, settingBinds: {}, messages: {}, slots: {} },
      },
      page: { contentJson: { slots: { "page.main": [addedSection] } } },
    },
    presentation: { content: "sections" },
  });
  assert.ok(posted);
  assert.equal(posted.path, "/about");
  assert.equal(posted.templateKey, "page.default");

  const overlaid = applyPreviewDocuments({
    kind: "page",
    path: "/",
    templateKey: "page",
    moduleKey: "page",
    pageId: "page-1",
    siteId: "site-1",
    locale: "zh-cn",
    layout: { settings: {}, slots: { header: [] } },
    template: { settings: {}, slots: {} },
    page: { slots: { "page.main": [] } },
    fields: {},
    refs: {},
  }, posted);
  const adapted = adaptPublicPayload(overlaid, new URL("http://preview.local/_preview_"));
  assert.equal(adapted.kind, "page");
  if (adapted.kind !== "page") return;

  const main = pageSlot(adapted.template, adapted.page, "page.main", []);
  assert.equal(main.length, 1);
  assert.equal(main[0]?.id, "home-hero-1");
  assert.equal(main[0]?.key, "home-hero");
  assert.equal(main[0]?.setting.title, "Added");

  const header = slotInstances(adapted.theme, "header", ["header"]);
  assert.equal(header.length, 1);
  assert.equal(header[0]?.id, "header-1");
  assert.equal(header[0]?.key, "header");
  assert.equal(resolveThemeTemplateKey(adapted.page.templateKey, ["page", "article", "error"]), "page");
});

test("a hidden section stays in the preview document and drops out of the rendered slot", () => {
  const posted = normalizePreviewUpdate({
    type: "cms.preview.update",
    version: 1,
    revision: 4,
    value: {
      route: { path: "/", query: {} },
      layout: {
        contentJson: {
          slots: { header: [headerSection, { id: "header-2", key: "header", settings: {} }] },
          hiddens: ["header:header-2"],
        },
      },
      template: {
        templateKey: "page.default",
        contentJson: { slots: {} },
      },
      page: {
        contentJson: {
          slots: {
            "page.main": [
              { id: "1", key: "banner", settings: { title: "Hidden" } },
              { id: "2", key: "banner", settings: { title: "Kept" } },
            ],
          },
          hiddens: ["page.main:1"],
        },
      },
    },
  });
  assert.ok(posted);
  const overlaid = applyPreviewDocuments({
    kind: "page",
    path: "/",
    templateKey: "page",
    siteId: "site-1",
    locale: "zh-cn",
    layout: {},
    template: {},
    page: {},
    fields: {},
    refs: {},
  }, posted);
  const adapted = adaptPublicPayload(overlaid, new URL("http://preview.local/_preview_"));
  assert.equal(adapted.kind, "page");
  if (adapted.kind !== "page") return;
  assert.deepEqual(adapted.page.hiddens, ["page.main:1"]);
  assert.equal(adapted.page.slots?.["page.main"]?.length, 2);
  assert.deepEqual(pageSlot(adapted.template, adapted.page, "page.main", []).map((item) => item.id), ["2"]);
  assert.deepEqual(slotInstances(adapted.theme, "header", []).map((item) => item.id), ["header-1"]);
});

test("the editor preview marks the payload so the page does not start analytics", () => {
  const payload = { kind: "page", analytics: { enabled: true, consent: "required" } } as PagePayload;
  const shown = presentVisitorPayload(payload, true);
  assert.equal(shown.preview, true);
  assert.equal(shown.analytics.enabled, true);
  assert.equal(presentVisitorPayload(shown, true), shown);
  assert.equal(presentVisitorPayload(payload, false).preview, undefined);
});

test("an error template preview keeps the posted settings", () => {
  const posted = normalizePreviewUpdate({
    type: "cms.preview.update",
    version: 1,
    revision: 2,
    value: {
      template: {
        templateKey: "error",
        contentJson: {
          settings: { notFoundTitle: "Missing", showStatus: false },
          messages: { "code.404": "Gone" },
          slots: {},
        },
      },
    },
  });
  assert.ok(posted);
  const overlaid = applyPreviewDocuments({
    kind: "error",
    status: 404,
    reason: "no-page",
    siteId: "site-1",
    locale: "en",
    cache: "no-store",
  }, posted);
  const adapted = adaptPublicPayload(overlaid, new URL("http://preview.local/_preview_"));
  assert.equal(adapted.kind, "error");
  if (adapted.kind !== "error") return;
  assert.equal(adapted.status, 404);
  assert.equal(adapted.template?.key, "error");
  assert.equal(adapted.template?.setting.notFoundTitle, "Missing");
  assert.equal(adapted.template?.setting.showStatus, false);
  assert.equal(adapted.template?.messages["code.404"], "Gone");
  assert.equal(adapted.theme, undefined);
});

test("a theme preview reads layout drafts without a page or template", () => {
  const posted = normalizePreviewUpdate({
    type: "cms.preview.update",
    version: 1,
    revision: 1,
    target: { type: "theme", key: "theme" },
    value: {
      layout: {
        contentJson: {
          settings: { brandName: "Draft studio", contentMaxWidth: 1280 },
          messages: { tagline: "Draft tagline" },
          slots: {},
        },
      },
    },
  });
  assert.ok(posted);
  const overlaid = applyPreviewDocuments({
    kind: "error",
    status: 404,
    reason: "no-page",
    siteId: "site-1",
    themeId: "theme-1",
    locale: "en",
    cache: "no-store",
  }, posted);
  const adapted = adaptPublicPayload(overlaid, new URL("http://preview.local/_preview_?type=theme"));
  assert.equal(adapted.kind, "error");
  if (adapted.kind !== "error") return;
  const layout = useLayout(adapted);
  assert.equal(layout.setting.brandName, "Draft studio");
  assert.equal(layout.setting.contentMaxWidth, 1280);
  assert.equal(layout.messages.tagline, "Draft tagline");
  assert.equal(adapted.template, undefined);
});

test("an error template preview keeps posted theme and template slots", () => {
  const posted = normalizePreviewUpdate({
    type: "cms.preview.update",
    version: 1,
    revision: 3,
    value: {
      layout: {
        contentJson: {
          slots: { header: [{ id: "header-1", key: "header", settings: { wordmark: "Studio" } }] },
        },
      },
      template: {
        templateKey: "error",
        contentJson: {
          slots: { "error.top": [{ id: "main-1", key: "home-hero", settings: {} }] },
        },
      },
    },
  });
  assert.ok(posted);
  const overlaid = applyPreviewDocuments({
    kind: "error",
    status: 404,
    reason: "no-page",
    siteId: "site-1",
    locale: "en",
    themeId: "theme-1",
    cache: "no-store",
  }, posted);
  const adapted = adaptPublicPayload(overlaid, new URL("http://preview.local/_preview_"));
  assert.equal(adapted.kind, "error");
  if (adapted.kind !== "error") return;
  assert.equal(adapted.theme?.slots.header?.[0] && typeof adapted.theme.slots.header[0] === "object" && "key" in adapted.theme.slots.header[0] ? adapted.theme.slots.header[0].key : undefined, "header");
  assert.equal(adapted.template?.slots["error.top"]?.[0] && typeof adapted.template.slots["error.top"][0] === "object" && "key" in adapted.template.slots["error.top"][0] ? adapted.template.slots["error.top"][0].key : undefined, "home-hero");
});

test("an error page keeps site fields and asset refs", () => {
  const adapted = adaptPublicPayload({
    kind: "error",
    status: 404,
    reason: "no-page",
    siteId: "site-1",
    locale: "en-us",
    defaultLocale: "en-us",
    supportedLocales: ["en-us"],
    domainLocale: "en-us",
    cache: "public",
    fields: { site: { logo_white: { reference: "asset", id: "asset-1" } } },
    refs: { asset: { image: [{ id: "asset-1", url: "/_/public/storage/content?deliveryPath=image%2Flogo-white.webp" }] } },
  }, new URL("http://preview.local/missing"));
  assert.equal(adapted.kind, "error");
  if (adapted.kind !== "error") return;
  const logo = adapted.site?.fields?.logo_white;
  assert.equal(logo && typeof logo === "object" && "id" in logo ? logo.id : undefined, "asset-1");
  assert.equal(adapted.refs?.asset?.image?.[0] && typeof adapted.refs.asset.image[0] === "object" && "id" in adapted.refs.asset.image[0] ? adapted.refs.asset.image[0].id : undefined, "asset-1");
  assert.equal(adapted.site?.defaultLocale, "en-us");
  assert.equal(adapted.domain?.defaultLocale, "en-us");
});

test("an error page keeps the consent book", () => {
  const adapted = adaptPublicPayload({
    kind: "error",
    status: 404,
    reason: "no-page",
    siteId: "site-1",
    locale: "en-us",
    cache: "public",
    consent: { enabled: true, version: 2 },
  }, new URL("http://preview.local/missing"));
  assert.equal(adapted.kind, "error");
  if (adapted.kind !== "error") return;
  const consent = adapted.consent && typeof adapted.consent === "object" ? adapted.consent as { enabled?: boolean; version?: number } : undefined;
  assert.equal(consent?.enabled, true);
  assert.equal(consent?.version, 2);
  const absent = adaptPublicPayload({
    kind: "error",
    status: 404,
    reason: "no-page",
    siteId: "site-1",
    locale: "en-us",
    cache: "public",
    consent: false,
  }, new URL("http://preview.local/missing"));
  assert.equal(absent.kind, "error");
  if (absent.kind === "error") assert.equal(absent.consent, false);
});

test("a newly selected footer image joins the preview resource table", () => {
  const reference = { reference: "asset.image", id: "footer-logo" };
  const merged = mergePreviewRefs<{ kind: "page"; refs: PublicRefs }>({
    kind: "page",
    refs: {},
  }, {
    asset: {
      image: [{
        id: "footer-logo",
        url: "/logo.png",
        alt: "Logo",
        contentType: "image/png",
        delivery: { type: "file", url: "/logo.png" },
      }],
    },
  });
  assert.equal(imageField(merged, reference).src, "/logo.png");
  const images = merged.refs?.asset?.image ?? [];
  assert.equal(images.length, 1);
  const logo = images.find((item) => item && typeof item === "object" && "id" in item && item.id === "footer-logo");
  assert.equal(logo && typeof logo === "object" && "url" in logo ? logo.url : undefined, "/logo.png");
});

test("a preview document without an editor revision is not an update", () => {
  assert.equal(normalizePreviewUpdate({
    type: "cms.preview.update",
    version: 1,
    revision: 0,
    value: { route: { path: "/" } },
  }), undefined);
});

test("section preview updates retain the submitted component instance", () => {
  const section = { id: "preview-banner", key: "banner", setting: { title: "Draft title" }, messages: {} };
  assert.deepEqual(normalizePreviewUpdate({ section }), { revision: 0, section });
});
