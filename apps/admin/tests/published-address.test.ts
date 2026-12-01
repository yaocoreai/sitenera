import assert from "node:assert/strict";
import test from "node:test";

import { cmsAssetPublishedAddress } from "@admin/features/cms/assets/lib/published-address.ts";
import { managedFilePublishedAddress } from "@admin/features/internal/storage/lib/published-address.ts";

test("an asset item copies its published address", () => {
  assert.equal(
    cmsAssetPublishedAddress({
      resourceDriverKey: "remote-file",
      resolution: "unverified",
      deliveryUrl: " https://cdn.example.com/cover.jpg ",
      resourceId: "https://cdn.example.com/cover.jpg",
    }),
    "https://cdn.example.com/cover.jpg",
  );
  assert.equal(
    cmsAssetPublishedAddress({
      resourceDriverKey: "site-link",
      deliveryUrl: "/docs",
      resourceId: "/docs",
    }),
    "/docs",
  );
  assert.equal(
    cmsAssetPublishedAddress({
      resourceDriverKey: "storage-entry",
      resolution: "resolved",
      publishedUrl: "https://cdn.example/files/default/08.%20HomePage%20IMG/a.webp",
      deliveryUrl: "/_/public/storage/content?deliveryPath=08.%20HomePage%20IMG/a.webp",
      resourceId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    }),
    "https://cdn.example/files/default/08.%20HomePage%20IMG/a.webp",
  );
  assert.equal(
    cmsAssetPublishedAddress({
      resourceDriverKey: "storage-entry",
      resolution: "resolved",
      deliveryUrl: "/_/public/storage/content?deliveryPath=08.%20HomePage%20IMG%2Fa.webp",
      resourceId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    }),
    "/storage/08.%20HomePage%20IMG/a.webp",
  );
  assert.equal(
    cmsAssetPublishedAddress({
      resourceDriverKey: "storage-entry",
      resolution: "resolved",
      resourceId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    }),
    "",
  );
  assert.equal(cmsAssetPublishedAddress({ deliveryUrl: "  " }), "");
});

test("only a public storage file has a published address", () => {
  assert.equal(
    managedFilePublishedAddress({
      visibility: "public",
      deliveryPath: "images/cover.jpg",
      publishedUrl: " https://cdn.example/files/default/images/cover.jpg ",
    }),
    "https://cdn.example/files/default/images/cover.jpg",
  );
  assert.equal(
    managedFilePublishedAddress({ visibility: "public", deliveryPath: "08. HomePage IMG/a.webp" }),
    "/storage/08.%20HomePage%20IMG/a.webp",
  );
  assert.equal(
    managedFilePublishedAddress({ visibility: "private", deliveryPath: "images/cover.jpg", publishedUrl: "https://cdn.example/cover.jpg" }),
    "",
  );
  assert.equal(managedFilePublishedAddress({ visibility: "public", deliveryPath: " " }), "");
});
