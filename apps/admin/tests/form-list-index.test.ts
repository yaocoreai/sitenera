import assert from "node:assert/strict";
import test from "node:test";

import { assignFormArrayItemIds, formObjectFieldPiece, numberFormArrayItems, sameFormObjectSummary } from "@admin/common/form/object/object-control-utils";
import { formTreeBindPath, formTreeValuePath, moveFormTreeNode, moveFormTreeNodeInto, numberFormTreeNodes, removeFormTreeNode } from "@admin/common/form/tree/tree-utils";
import { validateCmsSettingValues } from "@admin/features/cms/form/validation";
import { readDefaults, sanitizeStoredSettingValues, type SettingField } from "@admin/features/cms/theme/data/settings";

test("array ids follow the current order", () => {
  const numbered = assignFormArrayItemIds([
    { id: "9", label: "a" },
    { id: "3", label: "b" },
  ]);
  assert.deepEqual(numbered.map((item) => item.id), ["1", "2"]);
  const removed = assignFormArrayItemIds(numbered.filter((item) => item.label !== "a"));
  assert.equal(removed[0]?.id, "1");
  assert.equal(removed[0]?.label, "b");
});

test("arrays without an id stay unnumbered", () => {
  const items = numberFormArrayItems([{ label: "a" }, { label: "b" }]);
  assert.equal(Object.hasOwn(items[0]!, "id"), false);
});

test("an array item keeps its object when the position id is already correct", () => {
  const kept = { id: "2", label: "B" };
  const changed = { id: "1", label: "A2" };
  const numbered = numberFormArrayItems([changed, kept]);
  assert.equal(numbered[1], kept);
  assert.equal(numbered[0], changed);
});

test("tree ids restart under each parent", () => {
  const tree = numberFormTreeNodes([
    { id: "news", label: "News", children: [{ id: "post", label: "Post", children: [] }] },
    { id: "home", label: "Home", children: [] },
  ]);
  assert.equal(tree[0]?.id, "1");
  assert.equal(tree[0]?.label, "News");
  const nested = tree[0]?.children as { id: string; label: string }[];
  assert.equal(nested[0]?.id, "1");
  assert.equal(nested[0]?.label, "Post");
  assert.equal(tree[1]?.id, "2");
  assert.equal(tree[1]?.label, "Home");
});

test("a tree node keeps its object when the position id already matches", () => {
  const child = { id: "1", label: "Child", children: [] as unknown[] };
  const kept = { id: "2", label: "Kept", children: [] as unknown[] };
  const changed = { id: "1", label: "Changed", children: [child] };
  const numbered = numberFormTreeNodes([changed, kept]);
  assert.equal(numbered[0], changed);
  assert.equal(numbered[1], kept);
  assert.equal((numbered[0]?.children as unknown[])[0], child);
});

test("reordering a tree rewrites ids to the new positions", () => {
  const tree = numberFormTreeNodes([
    { id: "1", label: "A", children: [] },
    { id: "2", label: "B", children: [{ id: "1", label: "B1", children: [] }] },
  ]);
  const moved = moveFormTreeNode(tree, "2", "1");
  assert.equal(moved?.[0]?.label, "B");
  assert.equal(moved?.[0]?.id, "1");
  const nested = moved?.[0]?.children as { id: string; label: string }[];
  assert.equal(nested[0]?.id, "1");
  assert.equal(nested[0]?.label, "B1");
  assert.equal(moved?.[1]?.label, "A");
  assert.equal(moved?.[1]?.id, "2");
});

test("reordering children keeps the parent id and rewrites the child ids", () => {
  const tree = numberFormTreeNodes([
    {
      id: "1",
      label: "A",
      children: [
        { id: "1", label: "A1", children: [] },
        { id: "2", label: "A2", children: [] },
      ],
    },
  ]);
  const moved = moveFormTreeNode(tree, "1.2", "1.1");
  const nested = moved?.[0]?.children as { id: string; label: string }[];
  assert.equal(moved?.[0]?.id, "1");
  assert.equal(nested[0]?.label, "A2");
  assert.equal(nested[0]?.id, "1");
  assert.equal(nested[1]?.label, "A1");
  assert.equal(nested[1]?.id, "2");
});

test("moving a node under another parent restarts its id", () => {
  const tree = numberFormTreeNodes([
    { id: "1", label: "A", children: [] },
    { id: "2", label: "B", children: [] },
  ]);
  const moved = moveFormTreeNodeInto(tree, "2", "1");
  assert.equal(moved?.length, 1);
  assert.equal(moved?.[0]?.id, "1");
  assert.equal(moved?.[0]?.label, "A");
  const nested = moved?.[0]?.children as { id: string; label: string }[];
  assert.equal(nested[0]?.label, "B");
  assert.equal(nested[0]?.id, "1");
});

test("removing a tree node reuses the following number", () => {
  const tree = numberFormTreeNodes([
    { id: "1", label: "A", children: [] },
    { id: "2", label: "B", children: [] },
  ]);
  const removed = removeFormTreeNode(tree, "1");
  assert.equal(removed[0]?.label, "B");
  assert.equal(removed[0]?.id, "1");
});

const textField = (id: string): SettingField => ({ type: "text", id, label: id, default: "" });

test("placed section defaults record array and tree positions", () => {
  const fields: SettingField[] = [
    {
      type: "array",
      id: "buttons",
      label: "Buttons",
      default: [
        { label: "Item", tags: [{ text: "a" }, { text: "b" }] },
        { label: "More" },
      ],
      items: {
        type: "object",
        fields: [
          textField("label"),
          {
            type: "array",
            id: "tags",
            label: "Tags",
            default: [],
            items: { type: "object", fields: [textField("text")] },
          },
        ],
      },
    },
    {
      type: "object",
      id: "card",
      label: "Card",
      default: { title: "Hero" },
      fields: [textField("title")],
    },
    {
      type: "tree",
      id: "nodes",
      label: "Nodes",
      default: [{ title: "Root", children: [{ title: "Child", children: [] }] }],
      fields: [textField("title")],
    },
  ];
  const defaults = readDefaults(fields);
  const buttons = defaults.buttons as Array<Record<string, unknown>>;
  assert.equal(buttons[0]?.id, "1");
  assert.equal(buttons[1]?.id, "2");
  assert.equal(buttons[1]?.label, "More");
  const tags = buttons[0]?.tags as Array<Record<string, unknown>>;
  assert.equal(tags[0]?.id, "1");
  assert.equal(tags[0]?.text, "a");
  assert.equal(tags[1]?.id, "2");
  assert.equal(Object.hasOwn(defaults.card as object, "id"), false);
  assert.equal((defaults.card as { title: string }).title, "Hero");
  const nodes = defaults.nodes as Array<Record<string, unknown>>;
  assert.equal(nodes[0]?.id, "1");
  assert.equal(nodes[0]?.title, "Root");
  const children = nodes[0]?.children as Array<Record<string, unknown>>;
  assert.equal(children[0]?.id, "1");
  assert.equal(children[0]?.title, "Child");
});

test("extension setting types keep their default when a section is placed", () => {
  const fields = [{
    type: "survey",
    id: "survey",
    label: "Form",
    default: null,
  }, {
    type: "object",
    id: "submit",
    label: "Submit",
    default: { label: "Send Inquiry" },
    fields: [textField("label")],
  }] as SettingField[];
  assert.deepEqual(readDefaults(fields), {
    survey: null,
    submit: { label: "Send Inquiry" },
  });
  assert.deepEqual(validateCmsSettingValues(fields, {
    survey: { reference: "survey", id: "form-1" },
    submit: { label: "Send Inquiry" },
  }), []);
});

test("tree bind paths insert children between positions", () => {
  const tree = [{ children: [{}, {}] }];
  assert.equal(formTreeBindPath("1"), "1");
  assert.equal(formTreeBindPath("1.2"), "1.children.2");
  assert.equal(formTreeValuePath(tree, "1", "label"), "0.label");
  assert.equal(formTreeValuePath(tree, "1.2", "label"), "0.children.1.label");
});

test("sanitized array settings rewrite ids to the current order", () => {
  const fields: SettingField[] = [{
    type: "array",
    id: "buttons",
    label: "Buttons",
    default: [],
    items: { type: "object", fields: [textField("label")] },
  }];
  const stored = sanitizeStoredSettingValues(fields, {
    buttons: [{ id: "home", label: "Home" }, { id: "news", label: "News" }],
  });
  const buttons = stored.buttons as Array<Record<string, unknown>>;
  assert.deepEqual(buttons.map((item) => item.id), ["1", "2"]);
  assert.deepEqual(buttons.map((item) => item.label), ["Home", "News"]);
});

test("validating an array again does not reread an unchanged rich text document", () => {
  let visits = 0;
  const body: Record<string, unknown> = { references: [] };
  Object.defineProperty(body, "content", {
    enumerable: true,
    get() {
      visits += 1;
      return [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }];
    },
  });
  const fields: SettingField[] = [{
    type: "array",
    id: "slides",
    label: "Slides",
    default: [],
    items: {
      type: "object",
      fields: [
        textField("title"),
        { type: "rich", id: "body", label: "Body", default: null },
      ],
    },
  }];
  const second = { id: "2", title: "Second", body };
  validateCmsSettingValues(fields, { slides: [{ id: "1", title: "First", body: { references: [], content: [] } }, second] });
  const readOnce = visits;
  assert.ok(readOnce > 0);
  validateCmsSettingValues(fields, { slides: [{ id: "1", title: "Renamed", body: { references: [], content: [] } }, second] });
  assert.equal(visits, readOnce);
});

test("an object summary stays equal when the visible text and image do", () => {
  const current = { title: "Hello", description: "Body", image: { src: "/a.png", alt: "A" } };
  assert.equal(sameFormObjectSummary(current, { ...current, image: { src: "/a.png", alt: "A" } }), true);
  assert.equal(sameFormObjectSummary(current, { ...current, title: "Next" }), false);
  assert.equal(sameFormObjectSummary(current, { ...current, image: "/a.png" }), false);
});

test("a named object draft compares by reference", () => {
  const slides = [{ id: "1", body: { content: [] } }];
  assert.equal(formObjectFieldPiece(slides), slides);
  assert.notEqual(formObjectFieldPiece(slides), formObjectFieldPiece([{ ...slides[0] }]));
  assert.equal(formObjectFieldPiece("A"), formObjectFieldPiece("A"));
  assert.notEqual(formObjectFieldPiece("A"), formObjectFieldPiece("B"));
});

test("a named object draft distinguishes undefined from null", () => {
  const cleared = formObjectFieldPiece(undefined);
  assert.notEqual(cleared, undefined);
  assert.equal(cleared, formObjectFieldPiece(undefined));
  assert.notEqual(cleared, formObjectFieldPiece(null));
});
