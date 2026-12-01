import assert from "node:assert/strict";
import test from "node:test";
import { isCmsEmbedProvider } from "@admin/features/cms/assets/lib/embed-provider.ts";
import { cmsAssetOEmbedDimensions } from "@admin/features/cms/assets/lib/oembed.ts";
import { editorDeliveryUrl } from "@service/features/cms/asset/providers.ts";

test("editor resolve uses a public storage delivery path", () => {
  assert.equal(
    editorDeliveryUrl({
      providerKey: "storage",
      resourceId: "file-id",
      visibility: "public",
      storageKey: "default",
      deliveryPath: "images/cover.jpg",
    }),
    "/_/public/storage/content?deliveryPath=images%2Fcover.jpg",
  );
  assert.equal(
    editorDeliveryUrl({
      providerKey: "storage",
      resourceId: "file-id",
      visibility: "private",
      storageKey: "default",
      deliveryPath: "images/cover.jpg",
    }),
    "",
  );
  assert.equal(
    editorDeliveryUrl({
      providerKey: "storage",
      resourceId: "file-id",
    }),
    "",
  );
  assert.equal(
    editorDeliveryUrl({
      providerKey: "storage",
      resourceId: "file-id",
      visibility: "public",
      storageKey: "default",
      deliveryPath: "images/cover.jpg",
      publicStorageBase: "http://cdn.example/default",
    }),
    "http://cdn.example/default/images/cover.jpg",
  );
  assert.equal(
    editorDeliveryUrl({
      providerKey: "youtube",
      resourceId: "abc",
    }),
    "https://www.youtube-nocookie.com/embed/abc",
  );
});

test("storage and remote files are not embed previews", () => {
  assert.equal(isCmsEmbedProvider("youtube"), true);
  assert.equal(isCmsEmbedProvider("vimeo"), true);
  assert.equal(isCmsEmbedProvider("spotify"), true);
  assert.equal(isCmsEmbedProvider("soundcloud"), true);
  assert.equal(isCmsEmbedProvider("storage"), false);
  assert.equal(isCmsEmbedProvider("remote-url"), false);
  assert.equal(isCmsEmbedProvider(undefined), false);
});

test("fractional oEmbed dimensions are omitted", () => {
  assert.deepEqual(cmsAssetOEmbedDimensions({ width: 1280, height: 720 }), {
    width: 1280,
    height: 720,
  });
  assert.deepEqual(cmsAssetOEmbedDimensions({ width: 1280, height: 720.5 }), {});
  assert.deepEqual(cmsAssetOEmbedDimensions(null), {});
});
