import assert from "node:assert/strict";
import test from "node:test";

import { planVirtualAssetPaste } from "@admin/features/cms/assets/lib/virtual-asset-paste.ts";
import { HttpError } from "@admin/api/http/error.ts";
import { isMissingStorageFolder } from "@admin/features/cms/assets/lib/storage-folder-error.ts";

const directories = [
  { id: "album", parentId: null },
  { id: "covers", parentId: "album" },
];

test("search move removes the folder that actually contains the asset", () => {
  assert.deepEqual(
    planVirtualAssetPaste({
      mode: "move",
      directoryIds: ["covers"],
      selectedRoots: [],
      directories,
      searching: true,
      targetDirectoryId: "archive",
    }),
    { skip: false, directoryIds: ["archive"] },
  );
});

test("search move inside a folder removes descendant memberships", () => {
  assert.deepEqual(
    planVirtualAssetPaste({
      mode: "move",
      directoryIds: ["covers"],
      selectedRoots: [],
      directories,
      searching: true,
      sourceDirectoryId: "album",
      targetDirectoryId: "archive",
    }),
    { skip: false, directoryIds: ["archive"] },
  );
});

test("folder move keeps an asset that already travels with the selected folder", () => {
  assert.deepEqual(
    planVirtualAssetPaste({
      mode: "move",
      directoryIds: ["covers"],
      selectedRoots: [{ id: "album", parentId: null }],
      directories,
      searching: true,
      targetDirectoryId: "archive",
    }),
    { skip: true },
  );
});

test("direct move only leaves the folder being viewed", () => {
  assert.deepEqual(
    planVirtualAssetPaste({
      mode: "move",
      directoryIds: ["album", "other"],
      selectedRoots: [],
      directories,
      searching: false,
      sourceDirectoryId: "album",
      targetDirectoryId: "archive",
    }),
    { skip: false, directoryIds: ["other", "archive"] },
  );
});

test("a storage folder is already gone when its files were removed first", () => {
  assert.equal(
    isMissingStorageFolder(
      new HttpError("Storage directory not found", { status: 404 }),
    ),
    true,
  );
  assert.equal(
    isMissingStorageFolder(new HttpError("Storage directory is locked", { status: 409 })),
    false,
  );
  assert.equal(isMissingStorageFolder(new Error("Storage directory not found")), false);
});
