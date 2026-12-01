import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { preserveUnsavedGroupValues, submittedGroupValues } from "../src/common/form/form-control-utils.ts";

describe("preserveUnsavedGroupValues", () => {
  it("replaces the whole form when it has no group controller", () => {
    const nextDefaults = { account: "admin", name: "Server" };
    const result = preserveUnsavedGroupValues(
      nextDefaults,
      { account: "admin-check", name: "Local" },
      { account: "admin", name: "Superboy" },
      [
        { name: "account", label: "Login account", type: "input" },
        { name: "name", label: "Display name", type: "input" },
      ],
    );
    assert.equal(result, nextDefaults);
  });

  it("keeps unsaved edits on the other segment when defaults refresh", () => {
    const result = preserveUnsavedGroupValues(
      { title: "Saved title", note: "Saved note" },
      { title: "Saved title", note: "Local note" },
      { title: "Old title", note: "Old note" },
      [
        { key: "sections", type: "tab-group", options: [] },
        { name: "title", label: "Title", type: "input", group: "settings" },
        { name: "note", label: "Note", type: "textarea", group: "content" },
      ],
    );
    assert.deepEqual(result, { title: "Saved title", note: "Local note" });
  });

  it("does not keep a segment that still matches the last committed snapshot", () => {
    const result = preserveUnsavedGroupValues(
      { title: "Saved title", note: "Saved note" },
      { title: "Saved title", note: "Old note" },
      { title: "Old title", note: "Old note" },
      [
        { key: "sections", type: "tab-group", options: [] },
        { name: "title", label: "Title", type: "input", group: "settings" },
        { name: "note", label: "Note", type: "textarea", group: "content" },
      ],
    );
    assert.deepEqual(result, { title: "Saved title", note: "Saved note" });
  });

  it("preserves nested array edits across default refreshes without dropping sibling rows", () => {
    type Values = { items: { title: string }[] };
    const result = preserveUnsavedGroupValues<Values>(
      { items: [{ title: "New default" }, { title: "Refreshed sibling" }] },
      { items: [{ title: "Edited" }, { title: "Old sibling" }] },
      { items: [{ title: "Old default" }, { title: "Old sibling" }] },
      [
        { key: "sections", type: "tab-group", options: [] },
        { name: "items.0.title", label: "Title", type: "input" },
      ],
    );
    assert.deepEqual(result, { items: [{ title: "Edited" }, { title: "Refreshed sibling" }] });
  });

  it("keeps a deliberately cleared field and accepts refreshed defaults for a missing field", () => {
    const fields = [
      { key: "sections", type: "tab-group" as const, options: [] },
      { name: "width" as const, label: "Width", type: "number" as const },
      { name: "height" as const, label: "Height", type: "number" as const },
    ];
    const result = preserveUnsavedGroupValues<{ width?: number; height?: number }>(
      { width: 30, height: 40 },
      { width: undefined },
      { width: 10, height: 20 },
      fields,
    );
    assert.deepEqual(result, { width: undefined, height: 40 });
  });
});

describe("submittedGroupValues", () => {
  const fields = [
    { key: "sections", type: "tab-group" as const, options: [] },
    { name: "title" as const, label: "Title", type: "input" as const, group: "settings" },
    { name: "note" as const, label: "Note", type: "textarea" as const, group: "content" },
  ];

  it("submits edits from every segment", () => {
    const result = submittedGroupValues(
      fields,
      { title: "Saved title", note: "Saved note" },
      { title: "Edited title", note: "Edited note" },
    );
    assert.deepEqual(result, { title: "Edited title", note: "Edited note" });
  });

  it("keeps the committed value when a live field is missing", () => {
    const result = submittedGroupValues(
      fields,
      { title: "Saved title", note: "Saved note" },
      { title: "Edited title" },
    );
    assert.deepEqual(result, { title: "Edited title", note: "Saved note" });
  });

  it("submits an explicit clear at an indexed field without removing adjacent values", () => {
    type Values = { items: { size?: number }[] };
    const result = submittedGroupValues<Values>(
      [
        { key: "sections", type: "tab-group", options: [] },
        { name: "items[0].size" as "items.0.size", label: "Size", type: "number" },
      ],
      { items: [{ size: 10 }, { size: 20 }] },
      { items: [{ size: undefined }, {}] },
    );
    assert.deepEqual(result, { items: [{ size: undefined }, { size: 20 }] });
  });

  it("copies changed branches without changing the live or committed rows", () => {
    type Values = { items: { width: number; height: number }[]; untouched: { title: string } };
    const first = Object.freeze({ width: 10, height: 20 });
    const second = Object.freeze({ width: 30, height: 40 });
    const untouched = Object.freeze({ title: "Committed" });
    const baseline: Values = { items: [first, second], untouched };
    const edited = Object.freeze({ width: 11, height: 21 });
    const current: Values = { items: [edited, second], untouched: { title: "Draft only" } };
    Object.freeze(baseline.items);
    Object.freeze(current.items);

    const result = submittedGroupValues<Values>([
      { key: "sections", type: "tab-group", options: [] },
      { name: "items.0.width", type: "number", label: "Width" },
      { name: "items.0.height", type: "number", label: "Height" },
    ], baseline, current);

    assert.deepEqual(result, { items: [edited, second], untouched });
    assert.notEqual(result.items[0], first);
    assert.equal(result.items[1], second);
    assert.equal(result.untouched, untouched);
    assert.deepEqual(baseline.items, [first, second]);
    assert.deepEqual(current.items, [edited, second]);
  });

  it("returns the live form when there is no group controller", () => {
    const current = { title: "Edited title" };
    const result = submittedGroupValues(
      [{ name: "title", label: "Title", type: "input" }],
      { title: "Saved title" },
      current,
    );
    assert.equal(result, current);
  });
});
