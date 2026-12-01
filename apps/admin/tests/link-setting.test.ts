import assert from "node:assert/strict";
import test from "node:test";

import { fromFormValues, normalizeSettingValue, toFormValues, type SettingField } from "../src/features/cms/theme/data/settings.ts";
import { readCmsLinkSettingValues } from "../src/features/cms/form/editor-document.ts";

const link = { id: "href", type: "link" as const, label: "Link", default: null };

test("a link setting keeps a previously stored string address", () => {
  assert.equal(normalizeSettingValue(link, "https://www.baidu.com"), "https://www.baidu.com");
  assert.equal(normalizeSettingValue(link, "  /products  "), "/products");
  assert.equal(normalizeSettingValue(link, "   "), null);
  assert.equal(normalizeSettingValue(link, null), null);
  assert.deepEqual(
    normalizeSettingValue(link, { reference: "asset.link", id: "link-1", target: "_blank" }),
    { reference: "asset.link", id: "link-1", target: "_blank" },
  );
});

test("clearing a link keeps it empty when reopening section settings", () => {
  const destination = { ...link, default: "/products" };
  const fields: SettingField[] = [
    destination,
    { id: "button", type: "object", label: "Button", fields: [destination], default: {} },
    { id: "cards", type: "array", label: "Cards", items: { type: "object", fields: [destination] }, default: [{}] },
    { id: "menu", type: "tree", label: "Menu", fields: [destination], default: [{ children: [{}] }] },
  ];
  const defaults = toFormValues(fields, {});
  const cleared = {
    href: null,
    button: { href: null },
    cards: [{ id: "1", href: null }],
    menu: [{ id: "1", href: null, children: [{ id: "1", href: null, children: [] }] }],
  };
  const saved = fromFormValues(fields, cleared, defaults);
  assert.deepEqual(toFormValues(fields, JSON.parse(JSON.stringify(saved))), cleared);
  assert.deepEqual(toFormValues(fields, {
    button: {},
    cards: [{}],
    menu: [{ children: [{}] }],
  }), {
    href: "/products",
    button: { href: "/products" },
    cards: [{ id: "1", href: "/products" }],
    menu: [{ id: "1", href: "/products", children: [{ id: "1", href: "/products", children: [] }] }],
  });
});

test("editing a link list preserves its stored address strings", () => {
  const links: SettingField = { ...link, type: "links", default: [] };
  const existing = { reference: "module.product", id: "product-1", target: "_self" };
  const direct = { href: "#faq", target: "_blank" };
  const added = { reference: "asset.file", id: "file-1", target: "_blank" };
  const fields = [links];
  const defaults = toFormValues(fields, { href: ["/products", existing, direct, "mailto:sales@example.com"] });
  const entries = readCmsLinkSettingValues(defaults.href as unknown[]);
  const saved = fromFormValues(fields, { href: [...entries, added] }, defaults, "href");
  assert.deepEqual(toFormValues(fields, saved).href, ["/products", existing, direct, "mailto:sales@example.com", added]);
});

test("mixed media settings round-trip real references and stored gallery metadata", () => {
  const fields: SettingField[] = [{
    id: "images", type: "files", label: "Images and videos", default: null,
    assetTypes: ["image", "video"],
  }];
  const image = { reference: "asset.image", id: "picture" };
  const video = { reference: "asset.video", id: "clip" };
  const old = { id: "1", kind: "video", video, alt: "Close-up", poster: image };
  const embed = { id: "2", kind: "iframe", embedUrl: "https://www.youtube.com/embed/example" };
  const previous = { images: [image, old, embed] };
  const form = toFormValues(fields, previous);
  assert.deepEqual(form, previous);
  const saved = fromFormValues(fields, { images: [...form.images as unknown[], video] }, previous, "images");
  assert.deepEqual(saved.images, [image, old, embed, video]);
});
