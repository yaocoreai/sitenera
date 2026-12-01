import assert from "node:assert/strict";
import test from "node:test";
import {
  cmsAssetEditorMetadataPatch,
  cmsAssetEditorPersistsStorageEntry,
  cmsAssetEditorViewableAddress,
} from "@admin/features/cms/assets/lib/editor-metadata.ts";

test("asset save leaves metadata the editor did not show", () => {
  const file = cmsAssetEditorMetadataPatch({
    titleOverride: undefined,
    status: "active",
  });
  assert.equal(file.titleOverride, null);
  assert.equal("alt" in file, false);
  assert.equal("width" in file, false);
  assert.equal("height" in file, false);
  assert.equal("durationSeconds" in file, false);
  assert.equal("publishedAt" in file, false);
  assert.equal("posterExtensionId" in file, false);

  const image = cmsAssetEditorMetadataPatch({
    titleOverride: "Cover",
    alt: undefined,
    width: null,
    height: 10,
    status: "active",
  });
  assert.equal(image.alt, null);
  assert.equal(image.width, null);
  assert.equal(image.height, 10);
  assert.equal("durationSeconds" in image, false);
  assert.equal("posterExtensionId" in image, false);
});

test("the editor can show a fixed delivery address without treating it as storage", () => {
  assert.equal(
    cmsAssetEditorViewableAddress({
      resourceDriverKey: "remote-file",
      resolution: "unverified",
      deliveryUrl: "https://cdn.example.com/cover.jpg",
      resourceId: "https://cdn.example.com/cover.jpg",
    }),
    "https://cdn.example.com/cover.jpg",
  );
  assert.equal(
    cmsAssetEditorViewableAddress({
      resourceDriverKey: "remote-file",
      resolution: "unverified",
      resourceId: "https://cdn.example.com/cover.jpg",
    }),
    "https://cdn.example.com/cover.jpg",
  );
  assert.equal(
    cmsAssetEditorViewableAddress({
      resourceDriverKey: "video-embed",
      deliveryUrl: "https://www.youtube-nocookie.com/embed/abc",
      resourceId: "abc",
    }),
    "https://www.youtube-nocookie.com/embed/abc",
  );
  assert.equal(
    cmsAssetEditorViewableAddress({
      resourceDriverKey: "storage-entry",
      resolution: "resolved",
      deliveryUrl: "/_/public/storage/content",
      resourceId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    }),
    "",
  );
  assert.equal(
    cmsAssetEditorViewableAddress({
      resourceDriverKey: "storage-entry",
      resolution: "missing",
      resourceId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    }),
    "",
  );
});

test("a missing storage file saves on the CMS record", () => {
  assert.equal(cmsAssetEditorPersistsStorageEntry("storage-entry", "resolved"), true);
  assert.equal(cmsAssetEditorPersistsStorageEntry("storage-entry", "missing"), false);
  assert.equal(cmsAssetEditorPersistsStorageEntry("remote-file", "unverified"), false);
});
