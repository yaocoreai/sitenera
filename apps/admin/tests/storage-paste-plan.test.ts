import assert from "node:assert/strict";
import test from "node:test";

import { toStorageLogicalPath } from "@admin/features/internal/storage/lib/directory-path.ts";
import {
  pastedStorageTargets,
  storageFileCoveredBySelectedFolders,
} from "@admin/features/internal/storage/lib/paste-plan.ts";

test("a file inside a selected storage folder is not pasted again", () => {
  assert.equal(storageFileCoveredBySelectedFolders("/album/covers", ["/album"]), true);
  assert.equal(storageFileCoveredBySelectedFolders("/album", ["/album"]), true);
});

test("a file outside the selected storage folder is still pasted", () => {
  assert.equal(storageFileCoveredBySelectedFolders("/album2", ["/album"]), false);
  assert.equal(storageFileCoveredBySelectedFolders("/", ["/album"]), false);
});

test("paste selection keeps top-level copies and moved files", () => {
  const copied = pastedStorageTargets({
    mode: "copy",
    targetFolderId: "/library",
    entries: [
      { kind: "folder", id: "/album", name: "album" },
      { kind: "folder", id: "/album/covers", name: "covers" },
      { kind: "file", id: "file-root", name: "root.png", folderPath: "/" },
      { kind: "file", id: "file-nested", name: "cover.png", folderPath: "/album" },
    ],
    fileCopies: [
      { sourceFileId: "file-root", fileId: "file-root-copy" },
      { sourceFileId: "file-nested", fileId: "file-nested-copy" },
    ],
  });
  assert.deepEqual(copied.folderPaths, ["/library/album"]);
  assert.deepEqual(copied.fileIds, ["file-root-copy"]);

  const moved = pastedStorageTargets({
    mode: "move",
    targetFolderId: null,
    entries: [{ kind: "file", id: "file-root", name: "root.png", folderPath: "/album" }],
    fileCopies: [],
  });
  assert.deepEqual(moved.folderPaths, []);
  assert.deepEqual(moved.fileIds, ["file-root"]);
});

test("asset directory ids use the catalog path without a root slash", () => {
  assert.equal(toStorageLogicalPath("/library/album"), "library/album");
  assert.equal(toStorageLogicalPath("library/album"), "library/album");
  assert.equal(toStorageLogicalPath("/"), "");
  assert.equal(toStorageLogicalPath(null), "");
});
