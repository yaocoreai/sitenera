import assert from "node:assert/strict";
import test from "node:test";

import {
  initialCmsAssetSelectorLocation,
  readCmsAssetSelectorLocation,
  resolveCmsAssetSelectorPlace,
  writeCmsAssetSelectorLocation,
} from "@admin/features/cms/assets/lib/selector-location.ts";
import {
  parseStorageSelectorLocation,
  readStorageSelectorLocation,
  storageSelectorDropsMount,
  storageSelectorInitialLocation,
  writeStorageSelectorLocation,
} from "@admin/features/internal/storage/lib/selector-location.ts";

function memory() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

test("storage file selector restores the last mount and directory", () => {
  const storage = memory();
  assert.equal(readStorageSelectorLocation(storage), undefined);
  writeStorageSelectorLocation({ mountKey: "asset", directory: "/images/hero" }, storage);
  assert.deepEqual(readStorageSelectorLocation(storage), {
    mountKey: "asset",
    directory: "/images/hero",
  });
  writeStorageSelectorLocation({ mountKey: "public", directory: null }, storage);
  assert.deepEqual(readStorageSelectorLocation(storage), {
    mountKey: "public",
    directory: null,
  });
});

test("storage file selector ignores a broken remembered location", () => {
  assert.equal(parseStorageSelectorLocation("{"), undefined);
  assert.equal(parseStorageSelectorLocation(JSON.stringify({ mountKey: "../secret", directory: "/a" })), undefined);
  assert.equal(parseStorageSelectorLocation(JSON.stringify({ mountKey: "asset", directory: "/a/../b" })), undefined);
  assert.equal(parseStorageSelectorLocation(JSON.stringify({ mountKey: "asset", directory: "/" }))?.directory, null);
});

test("a remembered storage mount survives a loading mount list", () => {
  assert.equal(storageSelectorDropsMount([], "asset", true), false);
  assert.equal(storageSelectorDropsMount(["public"], "asset", true), false);
  assert.equal(storageSelectorDropsMount(["public", "asset"], "asset", false), false);
  assert.equal(storageSelectorDropsMount(["public"], "asset", false), true);
});

test("a locked storage mount keeps only its own remembered directory", () => {
  assert.deepEqual(
    storageSelectorInitialLocation("public", { mountKey: "asset", directory: "/images" }, "public"),
    { mountKey: "public", directory: null },
  );
  assert.deepEqual(
    storageSelectorInitialLocation("asset", { mountKey: "asset", directory: "/images" }, "public"),
    { mountKey: "asset", directory: "/images" },
  );
  assert.deepEqual(storageSelectorInitialLocation(undefined, undefined, "public"), {
    mountKey: "public",
    directory: null,
  });
});

test("asset selector remembers provider and directory per site", () => {
  const storage = memory();
  const siteA = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
  const siteB = "6ba7b811-9dad-11d1-80b4-00c04fd430c8";
  writeCmsAssetSelectorLocation(siteA, {
    providerKey: "youtube",
    directoryId: "6ba7b812-9dad-11d1-80b4-00c04fd430c8",
  }, storage);
  writeCmsAssetSelectorLocation(siteB, {
    providerKey: "storage",
    directory: "/posters",
  }, storage);
  assert.deepEqual(readCmsAssetSelectorLocation(siteA, storage), {
    providerKey: "youtube",
    directoryId: "6ba7b812-9dad-11d1-80b4-00c04fd430c8",
  });
  assert.deepEqual(readCmsAssetSelectorLocation(siteB, storage), {
    providerKey: "storage",
    directory: "/posters",
  });
  writeCmsAssetSelectorLocation(siteA, { providerKey: "vimeo" }, storage);
  assert.deepEqual(readCmsAssetSelectorLocation(siteA, storage), { providerKey: "vimeo" });
  assert.equal(readCmsAssetSelectorLocation(siteB, storage)?.providerKey, "storage");
});

test("asset selector drops a remembered provider that the field cannot use", () => {
  const sources = [
    { id: "storage", providerKey: "storage" },
    { id: "youtube", providerKey: "youtube" },
  ];
  assert.deepEqual(
    resolveCmsAssetSelectorPlace(sources, {
      providerKey: "youtube",
      directoryId: "folder-1",
    }),
    { source: sources[1], directoryId: "folder-1", directory: undefined },
  );
  assert.deepEqual(
    resolveCmsAssetSelectorPlace(sources, {
      providerKey: "site-link",
      directory: "/links",
    }),
    { source: sources[0], directoryId: undefined, directory: undefined },
  );
  assert.equal(
    resolveCmsAssetSelectorPlace([], { providerKey: "storage" }).source,
    undefined,
  );
});

test("a link selector opens at its configured provider instead of the remembered asset directory", () => {
  const storage = memory();
  const sources = [{ providerKey: "storage" }, { providerKey: "site-link" }];
  writeCmsAssetSelectorLocation("site", { providerKey: "storage", directory: "/images" }, storage);
  const linkPlace = initialCmsAssetSelectorLocation("site", "site-link", storage);
  assert.deepEqual(resolveCmsAssetSelectorPlace(sources, linkPlace), {
    source: sources[1], directoryId: undefined, directory: undefined,
  });
  const assetPlace = initialCmsAssetSelectorLocation("site", undefined, storage);
  assert.deepEqual(resolveCmsAssetSelectorPlace(sources, assetPlace), {
    source: sources[0], directoryId: undefined, directory: "/images",
  });
  assert.deepEqual(resolveCmsAssetSelectorPlace(sources.slice(0, 1), linkPlace), {
    source: sources[0], directoryId: undefined, directory: undefined,
  });
});
