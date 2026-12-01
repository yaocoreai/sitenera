import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { formTreeValuePath, mergeFormTreeDraft, normalizeFormTreeValue } from "../src/common/form/tree/tree-utils.ts";

describe("normalizeFormTreeValue", () => {
  it("keeps a node array so a later render does not replace the stored tree", () => {
    const nodes = [{ id: "1", title: "Kept" }];
    assert.equal(normalizeFormTreeValue(nodes), nodes);
  });

  it("drops entries that are not nodes", () => {
    const node = { id: "1", title: "Kept" };
    assert.deepEqual(normalizeFormTreeValue([null, "text", node, []]), [node]);
  });

  it("drops sparse array slots that would shift displayed addresses", () => {
    const node = { id: "1", title: "Kept" };
    const nodes: unknown[] = [];
    nodes[1] = node;
    assert.deepEqual(normalizeFormTreeValue(nodes), [node]);
    assert.equal(formTreeValuePath(nodes, "1", "title"), "1.title");
  });

  it("returns an empty array for a non-array", () => {
    assert.deepEqual(normalizeFormTreeValue(undefined), []);
  });
});

describe("formTreeValuePath", () => {
  it("locates a visible child using the stored indexes at every level", () => {
    const tree = [null, { children: ["invalid", { video: "first" }, null, { video: "second" }] }];
    assert.equal(formTreeValuePath(tree, "1.2", "video"), "1.children.3.video");
    assert.equal(formTreeValuePath(tree, "1.2"), "1.children.3");
    assert.equal(formTreeValuePath(tree, "1.3", "video"), undefined);
  });
});

describe("mergeFormTreeDraft", () => {
  it("keeps the live child list when the editor resets a node field", () => {
    const children = [null, { id: "1", title: "Refreshed child" }];
    const live = { id: "1", title: "Edited", children };
    const draft = { id: "1", title: "Original", children: [{ id: "1", title: "Old child" }] };
    const merged = mergeFormTreeDraft(live, draft);
    assert.equal(merged.title, "Original");
    assert.equal(merged.children, children);
  });
});
