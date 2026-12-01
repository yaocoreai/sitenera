import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { findFormObjectStorageIndex, formArrayLiveLeaf, normalizeFormArrayValue } from "../src/common/form/object/object-control-utils.ts";

describe("formArrayLiveLeaf", () => {
  it("writes an object item at the changed field", () => {
    const leaf = formArrayLiveLeaf(1, "title", { id: "2", title: "Next" }, { id: "2", title: "Next" }, false);
    assert.deepEqual(leaf, { path: "1.title", value: "Next" });
  });

  it("replaces a transformed item instead of writing a field inside the stored value", () => {
    const leaf = formArrayLiveLeaf(0, "value", { value: "edited" }, "edited", true);
    assert.deepEqual(leaf, { path: "0", value: "edited" });
  });

  it("writes only the edited row when the sheet publishes an unnamed reset", () => {
    const item = { video: null };
    assert.deepEqual(formArrayLiveLeaf(1, undefined, item, item, false), { path: "1", value: item });
  });

  it("writes the visible item at its original index when the stored array has gaps", () => {
    const raw = [null, { video: "first" }, "invalid", { video: "second" }];
    const edited = { ...normalizeFormArrayValue(raw)[1], video: null };
    const storedIndex = findFormObjectStorageIndex(raw, 1);
    assert.equal(storedIndex, 3);
    assert.deepEqual(formArrayLiveLeaf(storedIndex, "video", edited, edited, false), { path: "3.video", value: null });
    assert.equal(findFormObjectStorageIndex(raw, 2), undefined);
  });
});
