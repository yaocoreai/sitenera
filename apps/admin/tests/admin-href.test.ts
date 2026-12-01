import assert from "node:assert/strict";
import test from "node:test";
import { cmsAssetSelectorAcceptsType, cmsAssetSelectorBrowseTypeForSource, cmsAssetSelectorSources } from "../src/features/cms/assets/lib/browser-query.ts";
import { isPublicLinkHref } from "../src/features/cms/assets/lib/site-link.ts";
import { isCmsDirectLinkHref, isCmsLinkHrefStored } from "../src/features/cms/contract/link.ts";

const selectorSources = [
  { providerKey: "storage", resourceDriverKey: "storage-entry" },
  { providerKey: "remote-url", resourceDriverKey: "remote-file" },
  { providerKey: "site-link", resourceDriverKey: "site-link" },
  { providerKey: "youtube", resourceDriverKey: "video-embed" },
  { providerKey: "vimeo", resourceDriverKey: "video-embed" },
  { providerKey: "spotify", resourceDriverKey: "audio-embed" },
  { providerKey: "soundcloud", resourceDriverKey: "audio-embed" },
];
test("admin link form rejects hrefs that contain header breaks", () => {
  assert.equal(isPublicLinkHref("https://example.com/docs"), true);
  assert.equal(isPublicLinkHref("HTTPS://example.com/docs"), true);
  assert.equal(isPublicLinkHref(" https://example.com/docs"), false);
  assert.equal(isPublicLinkHref("https://example.com/docs "), false);
  assert.equal(isPublicLinkHref("https:/example.com/docs"), false);
  assert.equal(isPublicLinkHref("https:\\\\example.com/docs"), false);
  assert.equal(isPublicLinkHref("https://example.com/do\tcs"), false);
  assert.equal(isPublicLinkHref("https://example.com/docs\u007f"), false);
  assert.equal(isPublicLinkHref("/docs"), false);
  assert.equal(isPublicLinkHref("#abc"), false);
  assert.equal(isPublicLinkHref("http://example.com/docs"), false);
  assert.equal(isPublicLinkHref("https://example.com/\r\nSet-Cookie: a=1"), false);
  assert.equal(isPublicLinkHref("/docs\r\nSet-Cookie: a=1"), false);
  assert.equal(isPublicLinkHref("/\\evil.com"), false);
});

test("direct CMS href values accept anchors without creating an asset reference", () => {
  assert.equal(isCmsDirectLinkHref("#faq"), true);
  assert.equal(isCmsDirectLinkHref("#section_2"), true);
  assert.equal(isCmsDirectLinkHref("#section:details"), true);
  assert.equal(isCmsDirectLinkHref("#"), true);
  assert.equal(isCmsDirectLinkHref("javascript:alert(1)"), true);
  assert.equal(isCmsDirectLinkHref("JAVASCRIPT:alert(1)"), true);
  assert.equal(isCmsDirectLinkHref("/docs?view=full"), false);
  assert.equal(isCmsDirectLinkHref("https://example.com/docs"), false);
  assert.equal(isCmsDirectLinkHref("https:/example.com/docs"), false);
  assert.equal(isCmsDirectLinkHref("mailto:ada@example.com"), false);
  assert.equal(isCmsDirectLinkHref(" javascript:alert(1)"), false);
  assert.equal(isCmsLinkHrefStored({ href: "#faq", target: "_blank" }), true);
  assert.equal(isCmsLinkHrefStored({ href: "#faq", target: "_blank", id: "ignored" }), false);
});

test("selector lists every mount and hides Link unless the field asks for it", () => {
  const mounts = ["storage", "remote-url", "youtube", "vimeo", "spotify", "soundcloud"];
  assert.deepEqual(cmsAssetSelectorSources(selectorSources).map((source) => source.providerKey), mounts);
  assert.deepEqual(
    cmsAssetSelectorSources(selectorSources, undefined, true).map((source) => source.providerKey),
    ["storage", "remote-url", "site-link", "youtube", "vimeo", "spotify", "soundcloud"],
  );
  assert.deepEqual(
    cmsAssetSelectorSources(selectorSources, ["storage", "youtube"]).map((source) => source.providerKey),
    ["storage", "youtube"],
  );
});

test("embed mounts list their own resources, and a typed field only confirms its own kind", () => {
  for (const providerKey of ["youtube", "vimeo", "spotify", "soundcloud"]) {
    assert.equal(cmsAssetSelectorBrowseTypeForSource("image", providerKey), "all");
    assert.equal(cmsAssetSelectorBrowseTypeForSource("video", providerKey), "all");
    assert.equal(cmsAssetSelectorBrowseTypeForSource("audio", providerKey), "all");
    assert.equal(cmsAssetSelectorBrowseTypeForSource("file", providerKey), "all");
    assert.equal(cmsAssetSelectorBrowseTypeForSource(undefined, providerKey), "all");
  }
  assert.equal(cmsAssetSelectorBrowseTypeForSource("image", "storage"), "image");
  assert.equal(cmsAssetSelectorBrowseTypeForSource("video", "remote-url"), "video");
  assert.equal(cmsAssetSelectorBrowseTypeForSource("audio", "site-link"), "audio");
  assert.equal(cmsAssetSelectorBrowseTypeForSource("file", "storage"), "all");
  assert.equal(cmsAssetSelectorBrowseTypeForSource(undefined, "storage"), "all");
  assert.equal(cmsAssetSelectorAcceptsType("image", "image"), true);
  assert.equal(cmsAssetSelectorAcceptsType("image", "video"), false);
  assert.equal(cmsAssetSelectorAcceptsType("video", "video"), true);
  assert.equal(cmsAssetSelectorAcceptsType("audio", "video"), false);
  assert.equal(cmsAssetSelectorAcceptsType("file", "video"), true);
  assert.equal(cmsAssetSelectorAcceptsType(undefined, "audio"), true);
  assert.equal(cmsAssetSelectorAcceptsType("image", undefined), false);
});
