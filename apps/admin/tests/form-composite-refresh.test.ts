import type { ComponentAgent } from "../src/common/agent/components.ts";
import type { CompositeHostApi } from "../src/common/form/composite-host-context.tsx";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { FormProvider, useForm, useFormContext, type UseFormReturn } from "react-hook-form";
import { createServer } from "vite";

test("live composite edits keep fields refreshed by their parent", async (t) => {
  const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
    resolve: { alias: { "@admin": adminRoot } },
    esbuild: { jsx: "automatic" },
    plugins: [{
      name: "test-sheet-without-transitions",
      enforce: "pre",
      transform(code, id) {
        if (id.endsWith("/common/form/array/index.tsx")) return code.replace('from "@dnd-kit/core"', 'from "virtual:test-array-dnd"');
      },
      resolveId(id) {
        if (id === "virtual:test-array-dnd") return "\0test-array-dnd";
      },
      load(id) {
        if (id === "\0test-array-dnd") {
          return `
            import { createElement } from "react";
            export { PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
            export const DragOverlay = () => null;
            export function DndContext({ children, onDragStart, onDragOver, onDragEnd, onDragCancel }) {
              const ids = children[0].props.items;
              return [ ...children,
                createElement("button", { key: "start", "data-test-array-drag-start": true,
                  onClick: () => {
                    onDragStart({ active: { id: ids[0] } });
                    onDragOver?.({ over: { id: ids.at(-1) } });
                  } }, "Start drag"),
                createElement("button", { key: "hover", "data-test-array-drag-hover": true,
                  onClick: () => {
                    onDragOver?.({ over: null });
                    onDragOver?.({ over: { id: ids.at(-1) } });
                  } }, "Hover again"),
                createElement("button", { key: "drop", "data-test-array-drag-drop": true,
                  onClick: () => onDragEnd({ active: { id: ids[0] }, over: { id: ids.at(-1) } }) }, "Drop"),
                createElement("button", { key: "cancel", "data-test-array-drag-cancel": true,
                  onClick: onDragCancel }, "Cancel drag"),
              ];
            }
          `;
        }
        if (id.endsWith("/common/shell/page-sheet.tsx")) {
          return `
            import { createElement, Fragment } from "react";
            import { PanelAgent } from "@admin/common/agent/panel";
            export function PageSheet({ children, open, agentLabel, onOpenChange, showOverlay }) {
              return createElement(Fragment, null,
                open && showOverlay ? createElement(PanelAgent, {
                  label: agentLabel, onClose: () => onOpenChange(false),
                }) : null,
                children,
              );
            }
          `;
        }
        if (id.endsWith("/common/table/index.ts")) {
          return `
            import { createElement } from "react";
            export function AppTable({ data, columns, getRowId, onRowDoubleClick, onDataReorder, onRowReorderStart, onRowReorderOver, onRowReorderFinish }) {
              const actions = columns.find(({ id }) => id === "__tree_object_actions__");
              const rows = data.map((original, index) => {
                const row = { id: getRowId(original, index), original };
                return createElement("div", { key: index },
                  createElement("button", { "data-test-tree-row": true, onDoubleClick: () => onRowDoubleClick(row) }, original.title),
                  actions?.cell({ row }),
                );
              });
              if (rows.length > 1) rows.push(createElement("button", {
                key: "start",
                "data-test-tree-drag-start": true,
                onClick: () => {
                  onRowReorderStart?.(getRowId(data[1], 1));
                  onRowReorderOver?.(getRowId(data[0], 0));
                },
              }, "Start moving second node"), createElement("button", {
                key: "move",
                "data-test-tree-move": true,
                onClick: () => {
                  onDataReorder(undefined, {
                    activeId: getRowId(data[1], 1),
                    overId: getRowId(data[0], 0),
                    horizontalOffset: 0,
                  });
                  onRowReorderFinish?.();
                },
              }, "Move second node"));
              return rows;
            }
          `;
        }
        if (id.endsWith("/common/ui/dropdown-menu.tsx")) {
          return `
            import { createElement } from "react";
            export const DropdownMenu = ({ children }) => children;
            export const DropdownMenuTrigger = () => null;
            export const DropdownMenuContent = DropdownMenu;
            export const DropdownMenuLabel = DropdownMenu;
            export const DropdownMenuSeparator = () => null;
            export const DropdownMenuGroup = DropdownMenu;
            export function DropdownMenuItem({ children, onSelect, disabled }) {
              return createElement("button", {
                "data-test-tree-remove": children === "Delete" ? true : undefined,
                "data-test-tree-edit": children === "Edit" ? true : undefined,
                "data-test-tree-add-child": children === "Add child" ? true : undefined,
                onClick: () => onSelect?.(),
                disabled,
              }, children);
            }
          `;
        }
        if (id.endsWith("/common/form/summary-list-item-actions.tsx")) {
          return `
            import { createElement } from "react";
            export function SummaryListItemActions({ onDelete, onCopy }) {
              return createElement("div", null,
                createElement("button", { "data-test-remove-item": true, onClick: onDelete }, "Remove item"),
                createElement("button", { "data-test-copy-item": true, onClick: onCopy }, "Copy item"),
              );
            }
          `;
        }
        if (id.endsWith("/common/ui/alert-dialog.tsx")) {
          return `
            import { createElement } from "react";
            export function AlertDialog({ children, open }) { return open ? children : null; }
            export const AlertDialogContent = ({ children }) => children;
            export const AlertDialogDescription = AlertDialogContent;
            export const AlertDialogFooter = AlertDialogContent;
            export const AlertDialogHeader = AlertDialogContent;
            export const AlertDialogTitle = AlertDialogContent;
            export const AlertDialogCancel = AlertDialogContent;
            export function AlertDialogAction({ children, onClick }) {
              return createElement("button", { "data-test-confirm-remove": true, onClick }, children);
            }
          `;
        }
      },
    }],
  });
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: "http://localhost" });
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousObserver = globalThis.MutationObserver;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.MutationObserver = dom.window.MutationObserver;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.getElementById("root")!;
  const root = createRoot(container);

  type Item = { title: string; details?: { description: string; video: string | null } | null; note?: string };
  type StoredItem = [string, Item["details"]];
  type TreeNode = Item & { id: string; children: TreeNode[] };
  type NestedItems = { items: (Item | null)[]; policy?: string };
  type Values = {
    object: Item | null;
    items: Item[];
    encoded: StoredItem[];
    nested: { encoded: StoredItem[] };
    nestedItems: NestedItems;
    nestedTree: { nodes: (TreeNode | null)[]; policy?: string };
  };
  const initial = { title: "Original", details: { description: "Old description", video: "clip" } } satisfies Item;
  const originalEncoding: StoredItem[] = [[initial.title, initial.details]];
  const sibling: StoredItem = ["Sibling", { description: "Old sibling", video: null }];
  const other: Item = { title: "Other item", details: { description: "Other description", video: "other-clip" } };
  const defaults: Values = {
    object: initial,
    items: [initial],
    encoded: originalEncoding,
    nested: { encoded: [...originalEncoding, sibling] },
    nestedItems: { items: [initial] },
    nestedTree: { nodes: [{ ...initial, id: "1", children: [] }] },
  };
  const latest = { title: "Refreshed", details: { description: "New description", video: "clip" } } satisfies Item;
  const cleared: Item = { ...latest, details: { ...latest.details, video: null } };

  try {
    const [
      { default: FormObjectControl },
      { default: FormArrayControl },
      { default: FormTreeControl },
      { CompositeSheetProvider },
      { useOptionalCompositeHost },
      { TooltipProvider },
      { ParentFormAgentContext },
      { ComponentAgentContext },
      { subscribeToFormChanges },
    ] = await Promise.all([
      server.ssrLoadModule("/common/form/object/index.tsx"),
      server.ssrLoadModule("/common/form/array/index.tsx"),
      server.ssrLoadModule("/common/form/tree/index.tsx"),
      server.ssrLoadModule("/common/form/composite-sheet-provider.tsx"),
      server.ssrLoadModule("/common/form/composite-host-context.tsx"),
      server.ssrLoadModule("/common/ui/tooltip.tsx"),
      server.ssrLoadModule("/common/form/agent.ts"),
      server.ssrLoadModule("/common/agent/components.ts"),
      server.ssrLoadModule("/common/form/form-value-subscription.ts"),
    ]);
    const registered = new Map<string, ComponentAgent>();
    function register(component: ComponentAgent) {
      registered.set(component.id, component);
      return () => { registered.delete(component.id); };
    }
    let parent: UseFormReturn<Values>;
    let sheet: UseFormReturn<Item>;
    let outerSheet: UseFormReturn<NestedItems>;
    function CaptureSheet({ fieldSchema }: { fieldSchema: { name: string } }) {
      sheet = useFormContext<Item>();
      return createElement("span", { "data-test-item-editor": true, "data-test-field": fieldSchema.name });
    }
    function CaptureOuterSheet() {
      outerSheet = useFormContext<NestedItems>();
      return null;
    }
    const fields = [{ type: "input", name: "details.video", label: "Video" }];
    const controls = { input: CaptureSheet, textarea: CaptureOuterSheet, array: FormArrayControl, tree: FormTreeControl };
    const summary = (item: Partial<Item>) => ({
      title: `${item.title ?? ""} | ${item.details?.description ?? ""} | ${item.details?.video ?? "cleared"}`,
    });
    const transforms = {
      readItem: ([title, details]: StoredItem): Item => ({ title, details }),
      writeItem: ({ title, details }: Item): StoredItem => [title, details],
    };
    const editable = (_item: Item, values: { policy?: string }) => values.policy !== "locked";

    function Harness({ name, values = defaults, agent = false, agentHidden = false, showControl = true, disabled = false, conditional = false, extraFields = [], onReadValues }: {
      name: keyof Values; values?: Values; agent?: boolean; agentHidden?: boolean; showControl?: boolean; disabled?: boolean; conditional?: boolean;
      extraFields?: { type: string; name: string; agentHidden?: boolean; props?: { inputType: string } }[];
      onReadValues?: () => void;
    }) {
      parent = useForm<Values>({ defaultValues: values });
      const nested = name === "nested" || name === "nestedItems" || name === "nestedTree";
      const type = name === "object" || nested ? "object" : "array";
      const props = nested ? { fields: [
        { type: "textarea", name: "capture", label: "Capture outer form" },
        name === "nestedTree"
          ? { type: "tree", name: "nodes", label: "Nested nodes", props: { fields, editable } }
          : {
            type: "array", name: name === "nested" ? "encoded" : "items", label: "Nested items",
            ...(conditional ? { visibleWhen: { field: "policy", operator: "equals", value: "open" } } : {}),
            props: { fields, editable, summary, defaultValue: initial, ...(name === "nested" ? transforms : {}) },
          },
      ] } : { fields: [...fields, ...extraFields], summary, ...(name === "encoded" ? transforms : {}) };
      const provider = onReadValues ? {
        ...parent,
        getValues: new Proxy(parent.getValues, {
          apply(target, receiver, args) {
            onReadValues();
            return Reflect.apply(target, receiver, args);
          },
        }),
      } : parent;
      const form = createElement(TooltipProvider, null, createElement(FormProvider, provider, createElement(CompositeSheetProvider, null,
        showControl ? createElement(type === "object" ? FormObjectControl : FormArrayControl, {
          controls,
          disabled,
          fieldSchema: { name, label: "Item", type, props, agentHidden },
        }) : null,
      )));
      return agent ? createElement(ComponentAgentContext.Provider, { value: register },
        createElement(ParentFormAgentContext.Provider, { value: "active" }, form)) : form;
    }

    let mountId = 0;
    async function open(name: keyof Values, values = defaults, expected: Partial<Item> = initial) {
      await act(() => root.render(createElement(Harness, { key: mountId++, name, values })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      assert.deepEqual(sheet.getValues(), expected);
    }
    async function openNested(name: "nested" | "nestedItems", values = defaults) {
      await act(() => root.render(createElement(Harness, { key: mountId++, name, values })));
      const outer = container.querySelector('[data-slot="card"]');
      assert.ok(outer);
      await act(() => outer.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const inner = container.querySelectorAll('[data-slot="card"]')[1];
      assert.ok(inner);
      await act(() => inner.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      assert.deepEqual(sheet.getValues(), initial);
    }
    const clearVideo = () => act(() => sheet.setValue("details.video", null));

    await t.test("rendering more array rows does not increase form snapshot reads", async () => {
      async function countReads(rowCount: number) {
        let reads = 0;
        const items = Array.from({ length: rowCount }, (_, index) => ({ ...initial, title: `Item ${index + 1}` }));
        await act(() => root.render(createElement(Harness, {
          key: mountId++, name: "items", values: { ...defaults, items }, onReadValues: () => { reads++; },
        })));
        assert.equal(container.querySelectorAll('[data-slot="card"]').length, rowCount);
        return reads;
      }
      const single = await countReads(1);
      assert.ok(single > 0);
      assert.equal(await countReads(25), single);
    });

    await t.test("an agent edit keeps the validation issue reported for the new value", async () => {
      await act(() => root.render(createElement(Harness, {
        key: mountId++, name: "object", agent: true, extraFields: [
          { type: "input", name: "private", agentHidden: true },
          { type: "input", name: "secret", props: { inputType: "password" } },
        ],
      })));
      await act(() => container.querySelector('[data-slot="card"]')!.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const component = [...registered.values()].find(({ kind }) => kind === "form");
      assert.ok(component);
      const unsubscribe = subscribeToFormChanges(sheet, (_values, info) => {
        if (info.name === "details.video") sheet.setError("details.video", { type: "validate", message: "The new value is invalid" });
      });
      try {
        const signal = new AbortController().signal;
        const edit = async () => {
          const { actions } = component.read();
          const inspected = await actions.inspect!.execute({}, signal);
          const { draftRevision } = inspected.output as { draftRevision: string };
          return actions.setValues!.execute({ draftRevision, values: { "details.video": "new-value" } }, signal);
        };
        await act(async () => { assert.equal((await edit()).status, "ok"); });
        assert.equal(sheet.getFieldState("details.video").error?.message, "The new value is invalid");
        await act(() => {
          sheet.setError("private", { type: "validate", message: "Private issue" });
          sheet.setError("secret", { type: "validate", message: "Secret issue" });
        });
        const inspected = await component.read().actions.inspect!.execute({}, signal);
        assert.deepEqual((inspected.output as { issues: unknown }).issues, [
          { field: "details.video", message: "The new value is invalid", code: "validate" },
        ]);
        await act(async () => { assert.equal((await edit()).status, "ok"); });
        assert.equal(sheet.getFieldState("details.video").error?.message, "The new value is invalid");
      } finally {
        unsubscribe();
      }
    });

    await t.test("nested inspection reads the parent validation error at the current item path", async () => {
      const signal = new AbortController().signal;
      for (const [name, errorPath] of [
        ["object", "object.details.video"],
        ["items", "items.1.details.video"],
      ] as const) {
        const values = name === "items" ? { ...defaults, items: [null, initial] } : defaults;
        await act(() => root.render(createElement(Harness, { key: mountId++, name, values, agent: true })));
        await act(() => container.querySelector('[data-slot="card"]')!.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
        const component = [...registered.values()].find(({ kind }) => kind === "form");
        assert.ok(component);
        await act(() => parent.setError(errorPath, { type: "validate", message: "Error from parent form" }));
        const inspect = () => component.read().actions.inspect!.execute({}, signal);
        assert.deepEqual((await inspect()).output?.issues, [
          { field: "details.video", code: "validate", message: "Error from parent form" },
        ]);
        await act(() => parent.clearErrors(errorPath));
        assert.deepEqual((await inspect()).output?.issues, []);
      }
    });

    await t.test("conditional composite controls mount and unmount with the live source draft", async () => {
      const name = "nestedItems";
      await act(() => root.render(createElement(Harness, { key: mountId++, name, agent: true, conditional: true })));
      await act(() => container.querySelector('[data-slot="card"]')!.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const outer = [...registered.values()].find((component) => component.kind === "form" &&
        component.read().context.fieldPath === name);
      assert.ok(outer);
      const signal = new AbortController().signal;
      async function inspect() {
        const result = await outer!.read().actions.inspect!.execute({}, signal);
        return result.output as { draftRevision: string; fields: { name: string; canOpenNestedEditor?: boolean }[] };
      }
      assert.equal((await inspect()).fields.some(({ name }) => name === "items"), false);
      await act(() => parent.setValue("nestedItems.policy", "open"));
      const visible = await inspect();
      assert.equal(visible.fields.find(({ name }) => name === "items")?.canOpenNestedEditor, true);
      const actions = outer.read().actions;
      const args = { field: "items", draftRevision: visible.draftRevision };
      const listed = await actions.listNestedItems!.execute(args, signal);
      const { items } = listed.output as { items: { itemRef: string }[] };
      await act(async () => {
        assert.equal((await actions.openNestedEditor!.execute({ ...args, itemRef: items[0]!.itemRef }, signal)).status, "ok");
      });
      assert.equal([...registered.values()].filter(({ kind }) => kind === "form").length, 2);
      await act(() => parent.setValue("nestedItems.policy", "closed"));
      assert.equal((await inspect()).fields.some(({ name }) => name === "items"), false);
      assert.equal([...registered.values()].filter(({ kind }) => kind === "form").length, 1);
    });

    for (const [name, field, path, leaf] of [
      ["nestedItems", "items", "nestedItems.items.1", "nestedItems.items.0.details.video"],
      ["nestedTree", "nodes", "nestedTree.nodes.1.children.1", "nestedTree.nodes.0.children.0.details.video"],
    ] as const) {
      await t.test(`the ${field} agent enforces the latest parent policy when listing, opening, and editing`, async () => {
        const arrayItem = { ...initial, id: "1" };
        const values: Values = {
          ...defaults,
          nestedItems: { items: [arrayItem] },
          nestedTree: { nodes: [{ ...initial, id: "1", children: [{ ...initial, id: "1", children: [] }] }] },
        };
        await act(() => root.render(createElement(Harness, { key: mountId++, name, agent: true, values })));
        await act(() => container.querySelector('[data-slot="card"]')!.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
        const signal = new AbortController().signal;
        const form = (path: string) => {
          const agent = [...registered.values()].find((component) =>
            component.kind === "form" && component.read().context.fieldPath === path);
          assert.ok(agent, path);
          return agent.read();
        };
        const revision = async (agent: ReturnType<typeof form>) => {
          const result = await agent.actions.inspect!.execute({}, signal);
          return (result.output as { draftRevision: string }).draftRevision;
        };
        async function target() {
          const agent = form(name);
          const draftRevision = await revision(agent);
          const args = { field, draftRevision };
          const list = async (parentRef?: string) => {
            const result = await agent.actions.listNestedItems!.execute({ ...args, ...(parentRef ? { parentRef } : {}) }, signal);
            assert.equal(result.status, "ok");
            return (result.output as { items: { itemRef: string; editable: boolean }[] }).items[0]!;
          };
          const root = await list();
          const item = field === "nodes" ? await list(root.itemRef) : root;
          return {
            editable: item.editable,
            open: () => agent.actions.openNestedEditor!.execute({ ...args, itemRef: item.itemRef }, signal),
          };
        }

        await act(() => parent.setValue(`${name}.policy`, "locked"));
        const locked = await target();
        assert.equal(locked.editable, false);
        assert.equal((await locked.open()).status, "unavailable");
        await act(() => parent.setValue(`${name}.policy`, "open"));
        const openable = await target();
        assert.equal(openable.editable, true);
        await act(async () => { assert.equal((await openable.open()).status, "ok"); });
        const inspectItem = () => form(path).actions.inspect!.execute({}, signal);
        await act(() => parent.setError(leaf, { type: "validate", message: "Issue on the selected item" }));
        assert.deepEqual((await inspectItem()).output?.issues, [
          { field: "details.video", code: "validate", message: "Issue on the selected item" },
        ]);
        await act(() => parent.clearErrors(leaf));
        assert.deepEqual((await inspectItem()).output?.issues, []);
        const edit = async () => {
          const agent = form(path);
          return agent.actions.setValues!.execute({ draftRevision: await revision(agent), values: { "details.video": "updated" } }, signal);
        };
        await act(() => parent.setValue(`${name}.policy`, "locked"));
        await act(async () => {
          assert.deepEqual(await edit(), { status: "unavailable", output: { reason: "nested_target_unavailable" } });
        });
        assert.equal(parent.getValues(leaf), "clip");
        await act(() => parent.setValue(`${name}.policy`, "open"));
        await act(async () => { assert.equal((await edit()).status, "ok"); });
        assert.equal(parent.getValues(leaf), "updated");
      });
    }

    await t.test("a nested form agent patches the parent draft and rejects revisions after an external edit or removal", async () => {
      await act(() => root.render(createElement(Harness, {
        key: mountId++, name: "object", agent: true, extraFields: [{ type: "input", name: "title" }],
      })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const component = [...registered.values()].at(-1)!;
      assert.ok(component);
      const signal = new AbortController().signal;
      async function inspect() {
        const result = await component.read().actions.inspect!.execute({}, signal);
        assert.equal(result.status, "ok");
        return ((result as { output: { draftRevision: string } }).output).draftRevision;
      }
      async function patch(revision: string) {
        return component.read().actions.setValues!.execute({ draftRevision: revision, values: { "details.video": "new-clip" } }, signal);
      }
      const old = await inspect();
      await act(() => parent.setValue("object.title", "External edit"));
      assert.equal((await patch(old)).status, "unavailable");
      const current = await inspect();
      await act(async () => { assert.equal((await patch(current)).status, "ok"); });
      assert.equal(parent.getValues("object.title"), "External edit");
      assert.equal(parent.getValues("object.details.video"), "new-clip");
      await act(() => parent.setValue("object.details.video", "updated-elsewhere"));
      await act(async () => { assert.equal((await patch(await inspect())).status, "ok"); });
      assert.equal(parent.getValues("object.details.video"), "new-clip");
      await act(() => parent.setValue("object.details", null));
      const afterClear = await component.read().actions.inspect!.execute({}, signal);
      assert.deepEqual((afterClear.output?.fields as { name: string }[]).map(({ name }) => name), ["title"]);
      assert.ok(!container.querySelector('[data-test-field="details.video"]'));
      assert.ok(container.querySelector('[data-test-field="title"]'));
      assert.equal((await patch(await inspect())).status, "unavailable");
      assert.equal(parent.getValues("object.details"), null);
      const previouslyAvailable = component.read();
      const previousRevision = await inspect();
      await act(() => parent.setValue("object", null));
      const removed = component.read();
      assert.deepEqual(await removed.actions.inspect!.execute({}, signal), {
        status: "unavailable", output: { reason: "draft_target_removed" },
      });
      assert.equal(removed.actions.setValues, undefined);
      assert.ok(!container.querySelector('[data-test-field="title"]'));
      assert.equal((await previouslyAvailable.actions.setValues!.execute({
        draftRevision: previousRevision, values: { title: "Stale write" },
      }, signal)).status, "unavailable");
      assert.equal(parent.getValues("object"), null);
      assert.equal(component.read().actions.submit, undefined);
    });

    await t.test("nested batch writes transformed array fields through the live parent draft", async () => {
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "nested", agent: true })));
      await act(() => container.querySelector('[data-slot="card"]')!.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const component = [...registered.values()].find((entry) => entry.kind === "form" && entry.read().context.fieldPath === "nested");
      assert.ok(component);
      const signal = new AbortController().signal;
      const inspect = async () => (await component.read().actions.inspect!.execute({}, signal)).output?.draftRevision as string;
      const oldRevision = await inspect();
      await act(() => parent.setValue("nested.encoded.1", ["External sibling", { description: "Updated externally", video: null }]));
      const changes = [{ path: ["encoded", 0, "details.video"], value: "new-clip" }];
      assert.equal((await component.read().actions.setNestedValues!.execute({ draftRevision: oldRevision, changes }, signal)).status, "unavailable");
      const revision = await inspect();
      await act(async () => {
        const result = await component.read().actions.setNestedValues!.execute({ draftRevision: revision, changes }, signal);
        assert.equal(result.status, "ok");
      });
      assert.equal(parent.getValues("nested.encoded.0.1.video"), "new-clip");
      assert.deepEqual(parent.getValues("nested.encoded.1"), ["External sibling", { description: "Updated externally", video: null }]);
    });

    await t.test("an initially empty object stays available to the agent", async () => {
      await act(() => root.render(createElement(Harness, {
        key: mountId++, name: "object", values: { ...defaults, object: null }, agent: true,
        extraFields: [{ type: "input", name: "title" }],
      })));
      await act(() => container.querySelector('[data-slot="card"]')!.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const component = [...registered.values()].find(({ kind }) => kind === "form");
      assert.ok(component);
      const signal = new AbortController().signal;
      const { actions } = component.read();
      const inspected = await actions.inspect!.execute({}, signal);
      assert.equal(inspected.status, "ok");
      await act(async () => {
        assert.equal((await actions.setValues!.execute({
          draftRevision: inspected.output?.draftRevision, values: { title: "New object" },
        }, signal)).status, "ok");
      });
      assert.deepEqual(parent.getValues("object"), { title: "New object" });
    });

    await t.test("manually opening an agent-hidden composite does not expose its child form", async () => {
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "object", agent: true, agentHidden: true })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      assert.ok(container.querySelector("[data-test-item-editor]"));
      assert.equal([...registered.values()].some(({ kind }) => kind === "form"), false);
    });

    for (const change of [{ agentHidden: true }, { disabled: true }, { showControl: false }]) {
      await t.test(`an open composite withdraws its form tools when its parent changes ${Object.keys(change)[0]}`, async () => {
        const props = { key: mountId++, name: "object" as const, agent: true };
        await act(() => root.render(createElement(Harness, props)));
        await act(() => container.querySelector('[data-slot="card"]')!.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
        const component = [...registered.values()].find(({ kind }) => kind === "form");
        assert.ok(component);
        const live = component.read();
        const signal = new AbortController().signal;
        const inspection = await live.actions.inspect!.execute({}, signal);
        const { draftRevision } = inspection.output as { draftRevision: string };
        await act(() => root.render(createElement(Harness, { ...props, ...change })));
        assert.equal([...registered.values()].some(({ kind }) => kind === "form"), false);
        const edit = await live.actions.setValues!.execute({ draftRevision, values: { "details.video": "obsolete" } }, signal);
        assert.equal(edit.status, "unavailable");
        assert.equal(parent.getValues("object.details.video"), "clip");
      });
    }

    await t.test("withdrawing an ancestor also withdraws form tools in deeper editors", async () => {
      const props = { key: mountId++, name: "nestedItems" as const, agent: true };
      await act(() => root.render(createElement(Harness, props)));
      await act(() => container.querySelector('[data-slot="card"]')!.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      await act(() => container.querySelectorAll('[data-slot="card"]')[1]!.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      assert.equal([...registered.values()].filter(({ kind }) => kind === "form").length, 2);
      await act(() => root.render(createElement(Harness, { ...props, agentHidden: true })));
      assert.equal([...registered.values()].filter(({ kind }) => kind === "form").length, 0);
    });

    await t.test("the active composite panel can close without losing its draft", async () => {
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "object", agent: true })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const panel = [...registered.values()].find(({ kind }) => kind === "panel");
      assert.ok(panel?.read().actions.close);
      await act(() => sheet.setValue("details.video", "retained"));
      await act(async () => {
        const result = await panel.read().actions.close!.execute({}, new AbortController().signal);
        assert.equal(result.status, "ok");
      });
      assert.equal(parent.getValues("object.details.video"), "retained");
    });

    await t.test("opening a sibling during dismissal replaces the closing frame", async () => {
      let host: CompositeHostApi | null = null;
      function CaptureHost() {
        host = useOptionalCompositeHost();
        return null;
      }
      const frame = (title: string) => ({
        title, breadcrumbLabel: title, value: {}, onLiveChange: () => {},
        render: () => createElement("span", { "data-test-frame": title }),
      });
      await act(() => root.render(createElement(ComponentAgentContext.Provider, { value: register },
        createElement(CompositeSheetProvider, null, createElement(CaptureHost)))));
      await act(() => host!.openRoot(frame("parent")));
      await act(() => host!.push(frame("first")));
      const panels = [...registered.values()].filter(({ kind }) => kind === "panel");
      assert.equal(panels.length, 1);
      await act(async () => {
        const result = await panels[0]!.read().actions.close!.execute({}, new AbortController().signal);
        assert.equal(result.status, "ok");
      });
      await act(() => host!.push(frame("second")));
      assert.deepEqual([...container.querySelectorAll("[data-test-frame]")].map(node => node.getAttribute("data-test-frame")), [
        "parent", "second",
      ]);
    });

    await t.test("an object summary retains the parent update and resetting the sheet only reverts its own edit", async () => {
      await open("object");
      await act(() => {
        parent.setValue("object.title", latest.title);
        parent.setValue("object.details.description", latest.details.description);
      });
      await clearVideo();
      assert.deepEqual(parent.getValues("object"), cleared);
      assert.match(container.textContent ?? "", /Refreshed \| New description \| cleared/);
      await act(() => sheet.reset());
      assert.deepEqual(parent.getValues("object"), latest);
    });

    await t.test("an open object sheet cannot recreate a value cleared by its parent", async () => {
      await open("object");
      await act(() => parent.setValue("object", null));
      await clearVideo();
      assert.equal(parent.getValues("object"), null);
      await act(() => parent.setValue("object", latest));
      await act(() => sheet.setValue("title", "Stale edit"));
      assert.deepEqual(parent.getValues("object"), latest);
    });

    await t.test("an object sheet stops writing after a clear and replacement between edits", async () => {
      await open("object");
      await act(() => {
        parent.setValue("object", null);
        parent.setValue("object", latest);
      });
      await clearVideo();
      assert.deepEqual(parent.getValues("object"), latest);
      await act(() => sheet.reset());
      assert.deepEqual(parent.getValues("object"), latest);
    });

    await t.test("opening an empty object sheet still allows its first edit", async () => {
      await open("object", { ...defaults, object: null }, {});
      await act(() => sheet.setValue("title", "New object"));
      assert.deepEqual(parent.getValues("object"), { title: "New object" });
      await act(() => parent.setValue("object", null));
      await clearVideo();
      assert.equal(parent.getValues("object"), null);
    });

    await t.test("a leaf edit cannot recreate a nested object cleared by the parent", async () => {
      await open("object");
      await act(() => parent.setValue("object.details", null));
      await clearVideo();
      assert.deepEqual(parent.getValues("object"), { ...initial, details: null });
      await act(() => sheet.setValue("title", latest.title));
      assert.deepEqual(parent.getValues("object"), { ...latest, details: null });
    });

    await t.test("resetting tracked leaves cannot recreate a nested object cleared by the parent", async () => {
      await open("items");
      await clearVideo();
      await act(() => parent.setValue("items.0.details", null));
      await act(() => sheet.reset());
      assert.deepEqual(parent.getValues("items"), [{ ...initial, details: null }]);
    });

    await t.test("resetting a whole draft leaves a removed branch absent", async () => {
      await open("object");
      await act(() => parent.setValue("object", { title: initial.title }));
      await act(() => sheet.reset({ ...initial, title: latest.title, details: { ...initial.details, video: null } }));
      assert.deepEqual(parent.getValues("object"), { title: latest.title });
    });

    await t.test("an ordinary array item retains fields refreshed inside the same record", async () => {
      await open("items");
      await act(() => parent.setValue("items", [latest]));
      await clearVideo();
      assert.deepEqual(parent.getValues("items"), [cleared]);
      assert.match(container.textContent ?? "", /Refreshed \| New description \| cleared/);
      await act(() => sheet.reset());
      assert.deepEqual(parent.getValues("items"), [latest]);
    });

    await t.test("an unnamed update retains an explicit clear whose JSON omits the field", async () => {
      await open("object");
      await act(() => parent.setValue("object.note", "Added by parent"));
      await act(() => sheet.reset({ ...initial, note: undefined }));
      assert.deepEqual(parent.getValues("object"), { ...initial, note: undefined });
    });

    await t.test("encoding a changed array item does not replace unrelated fields with the opening snapshot", async () => {
      await open("encoded");
      await act(() => parent.setValue("encoded", [[latest.title, latest.details]]));
      await clearVideo();
      assert.deepEqual(parent.getValues("encoded"), [[cleared.title, cleared.details]]);
      await act(() => sheet.reset());
      assert.deepEqual(parent.getValues("encoded"), [[latest.title, latest.details]]);
    });

    await t.test("a doubly nested transformed item reads the refreshed values from the outer form", async () => {
      await openNested("nested");
      const refreshedSibling: StoredItem = [sibling[0], { ...sibling[1], description: "Refreshed sibling" }];
      await act(() => parent.setValue("nested.encoded", [[latest.title, latest.details], refreshedSibling]));
      await clearVideo();
      assert.deepEqual(parent.getValues("nested.encoded"), [[cleared.title, cleared.details], refreshedSibling]);
      await act(() => sheet.reset());
      assert.deepEqual(parent.getValues("nested.encoded"), [[latest.title, latest.details], refreshedSibling]);
    });

    await t.test("resetting the outer sheet keeps newer siblings in the same array item", async () => {
      await openNested("nestedItems");
      await clearVideo();
      await act(() => parent.setValue("nestedItems.items.0.details.description", latest.details.description));
      await act(() => outerSheet.reset());
      assert.deepEqual(parent.getValues("nestedItems.items"), [{
        ...initial,
        details: { ...initial.details, description: latest.details.description },
      }]);
    });

    await t.test("the outer sheet resets its edited field on the matching row after a parent reorder", async () => {
      const values = { ...defaults, nestedItems: { items: [initial, other] } };
      await openNested("nestedItems", values);
      await clearVideo();
      const edited = { ...initial, details: { ...initial.details, video: null } };
      await act(() => parent.setValue("nestedItems.items", [other, edited]));
      await act(() => outerSheet.reset());
      assert.deepEqual(parent.getValues("nestedItems.items"), [other, initial]);
    });

    await t.test("the outer sheet resets the matching encoded row after a parent reorder", async () => {
      await openNested("nested");
      await clearVideo();
      const edited: StoredItem = [initial.title, { ...initial.details, video: null }];
      await act(() => parent.setValue("nested.encoded", [sibling, edited]));
      await act(() => outerSheet.reset());
      assert.deepEqual(parent.getValues("nested.encoded"), [sibling, [initial.title, initial.details]]);
    });

    await t.test("resetting the outer sheet keeps newer fields in the edited encoded row", async () => {
      await openNested("nested");
      await clearVideo();
      const refreshedDetails = { ...latest.details, video: null };
      await act(() => parent.setValue("nested.encoded", [[initial.title, refreshedDetails], sibling]));
      await act(() => outerSheet.reset());
      assert.deepEqual(parent.getValues("nested.encoded"), [[initial.title, latest.details], sibling]);
    });

    await t.test("property order in a reset does not overwrite externally refreshed values", async () => {
      await openNested("nestedItems");
      await clearVideo();
      await act(() => parent.setValue("nestedItems.items.0.details.description", latest.details.description));
      await act(() => outerSheet.reset({
        items: [{ details: { video: initial.details.video, description: initial.details.description }, title: initial.title }],
      }));
      assert.equal(parent.getValues("nestedItems.items.0.details.video"), initial.details.video);
      assert.equal(parent.getValues("nestedItems.items.0.details.description"), latest.details.description);
    });

    await t.test("a new gap in the parent array does not redirect a nested write", async () => {
      await openNested("nestedItems");
      await act(() => parent.setValue("nestedItems.items", [null, latest]));
      await clearVideo();
      assert.deepEqual(parent.getValues("nestedItems.items"), [null, cleared]);
    });

    await t.test("an open array editor follows its item when the parent reorders rows", async () => {
      await open("items", { ...defaults, items: [initial, other] });
      await act(() => parent.setValue("items", [other, initial]));
      await clearVideo();
      assert.deepEqual(parent.getValues("items"), [other, { ...initial, details: { ...initial.details, video: null } }]);
      await act(() => sheet.reset());
      assert.deepEqual(parent.getValues("items"), [other, initial]);
    });

    await t.test("an array sheet can follow a row refreshed before it moves", async () => {
      await open("items", { ...defaults, items: [initial, other] });
      await act(() => {
        parent.setValue("items", [latest, other]);
        parent.setValue("items", [other, latest]);
      });
      await clearVideo();
      assert.deepEqual(parent.getValues("items"), [other, cleared]);
    });

    await t.test("a removed array item cannot write into the row that takes its old position", async () => {
      await open("items", { ...defaults, items: [initial, other] });
      await act(() => parent.setValue("items", [other]));
      await clearVideo();
      assert.deepEqual(parent.getValues("items"), [other]);
    });

    await t.test("an array sheet cannot write to a replacement inserted after its row was removed", async () => {
      await open("items");
      await act(() => {
        parent.setValue("items", []);
        parent.setValue("items", [other]);
      });
      await clearVideo();
      assert.deepEqual(parent.getValues("items"), [other]);
    });

    await t.test("a nested array sheet sees removals made in the outermost form", async () => {
      await openNested("nestedItems");
      await act(() => {
        parent.setValue("nestedItems.items", []);
        parent.setValue("nestedItems.items", [other]);
      });
      await clearVideo();
      assert.deepEqual(parent.getValues("nestedItems.items"), [other]);
    });

    await t.test("a partial match after a same-size refresh cannot retarget the editor to another row", async () => {
      await open("items", { ...defaults, items: [initial, other] });
      await act(() => parent.setValue("items", [latest, initial]));
      await clearVideo();
      assert.deepEqual(parent.getValues("items"), [latest, initial]);
    });

    await t.test("a known peer move prevents writing to an unmatched array row at the old index", async () => {
      const third: Item = { ...other, title: "Third item" };
      const replacement: Item = { ...other, title: "Replacement" };
      const incoming = [replacement, latest, other];
      await open("items", { ...defaults, items: [initial, other, third] });
      await act(() => parent.setValue("items", incoming));
      await clearVideo();
      assert.deepEqual(parent.getValues("items"), incoming);
    });

    await t.test("an exact row swap can be followed alongside a refresh to a separate array row", async () => {
      const third: Item = { ...other, title: "Third item" };
      const updated = { ...third, title: "Refreshed third item" };
      await open("items", { ...defaults, items: [initial, other, third] });
      await act(() => parent.setValue("items", [other, initial, updated]));
      await clearVideo();
      assert.deepEqual(parent.getValues("items"), [other, { ...initial, details: { ...initial.details, video: null } }, updated]);
    });

    await t.test("an exact swap of peers leaves an independently refreshed array row editable", async () => {
      const third: Item = { ...other, title: "Third item" };
      await open("items", { ...defaults, items: [initial, other, third] });
      await act(() => parent.setValue("items", [latest, third, other]));
      await clearVideo();
      assert.deepEqual(parent.getValues("items"), [cleared, third, other]);
    });

    await t.test("an item opened from an older outer sheet still resolves against the clicked row", async () => {
      const values = { ...defaults, nestedItems: { items: [initial, other] } };
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "nestedItems", values })));
      const outer = container.querySelector('[data-slot="card"]');
      assert.ok(outer);
      await act(() => outer.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const inner = container.querySelectorAll('[data-slot="card"]')[1];
      assert.ok(inner);
      await act(() => parent.setValue("nestedItems.items", [other, initial]));
      await act(() => inner.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      await clearVideo();
      assert.deepEqual(parent.getValues("nestedItems.items"), [other, { ...initial, details: { ...initial.details, video: null } }]);
    });

    await t.test("array removal follows the target even if the parent reorders before confirmation", async () => {
      const values = { ...defaults, items: [initial, other] };
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "items", values })));
      const remove = container.querySelector<HTMLButtonElement>("[data-test-remove-item]");
      assert.ok(remove);
      await act(() => remove.click());
      const confirm = container.querySelector<HTMLButtonElement>("[data-test-confirm-remove]");
      assert.ok(confirm);
      await act(() => parent.setValue("items", [other, initial]));
      await act(() => confirm.click());
      assert.deepEqual(parent.getValues("items"), [other]);
    });

    await t.test("an array removal confirmation cannot remove a replacement row", async () => {
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "items" })));
      const remove = container.querySelector<HTMLButtonElement>("[data-test-remove-item]");
      assert.ok(remove);
      await act(() => remove.click());
      const confirm = container.querySelector<HTMLButtonElement>("[data-test-confirm-remove]");
      assert.ok(confirm);
      await act(() => {
        parent.setValue("items", []);
        parent.setValue("items", [other]);
        confirm.click();
      });
      assert.deepEqual(parent.getValues("items"), [other]);
    });

    await t.test("array removal follows a row refreshed before it moves", async () => {
      const values = { ...defaults, items: [initial, other] };
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "items", values })));
      const remove = container.querySelector<HTMLButtonElement>("[data-test-remove-item]");
      assert.ok(remove);
      await act(() => remove.click());
      const confirm = container.querySelector<HTMLButtonElement>("[data-test-confirm-remove]");
      assert.ok(confirm);
      await act(() => {
        parent.setValue("items", [latest, other]);
        parent.setValue("items", [other, latest]);
        confirm.click();
      });
      assert.deepEqual(parent.getValues("items"), [other]);
    });

    await t.test("dropping a removed array item leaves its replacement in place", async () => {
      const values = { ...defaults, items: [initial, other] };
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "items", values })));
      const start = container.querySelector<HTMLButtonElement>("[data-test-array-drag-start]");
      assert.ok(start);
      await act(() => start.click());
      await act(() => {
        parent.setValue("items", [other]);
        parent.setValue("items", [latest, other]);
      });
      const drop = container.querySelector<HTMLButtonElement>("[data-test-array-drag-drop]");
      assert.ok(drop);
      await act(() => drop.click());
      assert.deepEqual(parent.getValues("items"), [latest, other]);
    });

    await t.test("dropping a refreshed array item moves that item with its new values", async () => {
      const values = { ...defaults, items: [initial, other] };
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "items", values })));
      const start = container.querySelector<HTMLButtonElement>("[data-test-array-drag-start]");
      assert.ok(start);
      await act(() => start.click());
      await act(() => parent.setValue("items", [latest, other]));
      const drop = container.querySelector<HTMLButtonElement>("[data-test-array-drag-drop]");
      assert.ok(drop);
      await act(() => drop.click());
      assert.deepEqual(parent.getValues("items"), [other, latest]);
    });

    await t.test("a drop does not reorder against a replacement for its hovered array item", async () => {
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "items", values: { ...defaults, items: [initial, other] } })));
      const start = container.querySelector<HTMLButtonElement>("[data-test-array-drag-start]");
      assert.ok(start);
      await act(() => start.click());
      await act(() => {
        parent.setValue("items", [initial]);
        parent.setValue("items", [initial, latest]);
      });
      const drop = container.querySelector<HTMLButtonElement>("[data-test-array-drag-drop]");
      assert.ok(drop);
      await act(() => drop.click());
      assert.deepEqual(parent.getValues("items"), [initial, latest]);
    });

    await t.test("moving off an invalidated array item allows a new hover and drop", async () => {
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "items", values: { ...defaults, items: [initial, other] } })));
      const start = container.querySelector<HTMLButtonElement>("[data-test-array-drag-start]");
      assert.ok(start);
      await act(() => start.click());
      await act(() => {
        parent.setValue("items", [initial]);
        parent.setValue("items", [initial, latest]);
      });
      const hover = container.querySelector<HTMLButtonElement>("[data-test-array-drag-hover]");
      const drop = container.querySelector<HTMLButtonElement>("[data-test-array-drag-drop]");
      assert.ok(hover && drop);
      await act(() => hover.click());
      await act(() => drop.click());
      assert.deepEqual(parent.getValues("items"), [latest, initial]);
    });

    await t.test("a cancelled drag ignores a delayed drop and the next drag starts fresh", async () => {
      const values = { ...defaults, items: [initial, other] };
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "items", values })));
      const start = container.querySelector<HTMLButtonElement>("[data-test-array-drag-start]");
      const cancel = container.querySelector<HTMLButtonElement>("[data-test-array-drag-cancel]");
      const drop = container.querySelector<HTMLButtonElement>("[data-test-array-drag-drop]");
      assert.ok(start && cancel && drop);
      await act(() => start.click());
      await act(() => cancel.click());
      await act(() => drop.click());
      assert.deepEqual(parent.getValues("items"), [initial, other]);
      await act(() => start.click());
      await act(() => drop.click());
      assert.deepEqual(parent.getValues("items"), [other, initial]);
    });

    await t.test("copying and adding items start with the parent array's latest values", async () => {
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "nestedItems" })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const copy = container.querySelector<HTMLButtonElement>("[data-test-copy-item]");
      assert.ok(copy);
      await act(() => parent.setValue("nestedItems.items", [initial, other]));
      await act(() => copy.click());
      assert.deepEqual(parent.getValues("nestedItems.items"), [initial, initial, other]);

      const add = container.querySelector<HTMLButtonElement>('button[aria-label="Add"]');
      assert.ok(add);
      await act(() => parent.setValue("nestedItems.items.2.details.description", "Fresh sibling"));
      await act(() => add.click());
      assert.deepEqual(parent.getValues("nestedItems.items"), [
        initial, initial, { ...other, details: { ...other.details, description: "Fresh sibling" } }, initial,
      ]);
    });

    await t.test("a tree edit follows its node past a new gap and keeps refreshed children", async () => {
      await act(() => root.render(createElement(Harness, { key: "nestedTree", name: "nestedTree" })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const node = container.querySelector("[data-test-tree-row]");
      assert.ok(node);
      await act(() => node.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const children: TreeNode[] = [{ ...initial, id: "1", title: "Fresh child", children: [] }];
      const updatedNode: TreeNode = { ...latest, id: "1", children };
      await act(() => parent.setValue("nestedTree.nodes", [null, updatedNode]));
      await clearVideo();
      assert.deepEqual(parent.getValues("nestedTree.nodes"), [null, { ...updatedNode, details: cleared.details }]);
      await act(() => sheet.reset());
      assert.deepEqual(parent.getValues("nestedTree.nodes"), [null, updatedNode]);
    });

    await t.test("an open tree editor follows a moved node after the parent renumbers positions", async () => {
      const values = { ...defaults, nestedTree: { nodes: [...defaults.nestedTree.nodes, { ...other, id: "2", children: [] }] } };
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "nestedTree", values })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const node = container.querySelector("[data-test-tree-row]");
      assert.ok(node);
      await act(() => node.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const movedNode: TreeNode = { ...initial, id: "2", children: [] };
      const newFirst: TreeNode = { ...other, id: "1", children: [] };
      await act(() => parent.setValue("nestedTree.nodes", [newFirst, movedNode]));
      await clearVideo();
      assert.deepEqual(parent.getValues("nestedTree.nodes"), [newFirst, { ...movedNode, details: { ...initial.details, video: null } }]);
      await act(() => sheet.reset());
      assert.deepEqual(parent.getValues("nestedTree.nodes"), [newFirst, movedNode]);
    });

    await t.test("a renumbered tree swap can be followed alongside a refresh to a separate node", async () => {
      const second: TreeNode = { ...other, id: "2", children: [] };
      const third: TreeNode = { ...other, id: "3", title: "Third node", children: [] };
      const values = { ...defaults, nestedTree: { nodes: [...defaults.nestedTree.nodes, second, third] } };
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "nestedTree", values })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const node = container.querySelector("[data-test-tree-row]");
      assert.ok(node);
      await act(() => node.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const moved = { ...initial, id: "2", children: [] };
      const updated = { ...third, title: "Refreshed third node" };
      await act(() => parent.setValue("nestedTree.nodes", [{ ...second, id: "1" }, moved, updated]));
      await clearVideo();
      assert.deepEqual(parent.getValues("nestedTree.nodes"), [
        { ...second, id: "1" },
        { ...moved, details: { ...moved.details, video: null } },
        updated,
      ]);
    });

    await t.test("a nested tree sheet cannot write to a replacement inserted after its node was removed", async () => {
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "nestedTree" })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const node = container.querySelector("[data-test-tree-row]");
      assert.ok(node);
      await act(() => node.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const replacement: TreeNode = { ...other, id: "1", children: [] };
      await act(() => {
        parent.setValue("nestedTree.nodes", []);
        parent.setValue("nestedTree.nodes", [replacement]);
      });
      await clearVideo();
      assert.deepEqual(parent.getValues("nestedTree.nodes"), [replacement]);
    });

    await t.test("a tree removal does not guess the target when a refresh could be a move or a replacement", async () => {
      const values = { ...defaults, nestedTree: { nodes: [...defaults.nestedTree.nodes, { ...other, id: "2", children: [] }] } };
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "nestedTree", values })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const remove = container.querySelector<HTMLButtonElement>("[data-test-tree-remove]");
      assert.ok(remove);
      await act(async () => {
        remove.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const confirm = container.querySelector<HTMLButtonElement>("[data-test-confirm-remove]");
      assert.ok(confirm);
      const movedNode: TreeNode = { ...initial, id: "2", children: [] };
      const refreshed: TreeNode = { ...other, id: "1", children: [], details: { ...other.details, description: "Refreshed sibling" } };
      await act(() => parent.setValue("nestedTree.nodes", [refreshed, movedNode]));
      await act(() => confirm.click());
      assert.deepEqual(parent.getValues("nestedTree.nodes"), [refreshed, movedNode]);
    });

    await t.test("a nested tree removal confirmation cannot remove a replacement node", async () => {
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "nestedTree" })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const remove = container.querySelector<HTMLButtonElement>("[data-test-tree-remove]");
      assert.ok(remove);
      await act(async () => {
        remove.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const confirm = container.querySelector<HTMLButtonElement>("[data-test-confirm-remove]");
      assert.ok(confirm);
      const replacement: TreeNode = { ...other, id: "1", children: [] };
      await act(() => {
        parent.setValue("nestedTree.nodes", []);
        parent.setValue("nestedTree.nodes", [replacement]);
        confirm.click();
      });
      assert.deepEqual(parent.getValues("nestedTree.nodes"), [replacement]);
    });

    for (const action of ["edit", "add-child", "remove"]) {
      await t.test(`a deferred tree ${action} cannot act on a substitute node`, async () => {
        await act(() => root.render(createElement(Harness, { key: mountId++, name: "nestedTree" })));
        const card = container.querySelector('[data-slot="card"]');
        assert.ok(card);
        await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
        const item = container.querySelector<HTMLButtonElement>(`[data-test-tree-${action}]`);
        assert.ok(item);
        const replacement: TreeNode = { ...other, id: "1", children: [] };
        await act(async () => {
          item.click();
          parent.setValue("nestedTree.nodes", []);
          parent.setValue("nestedTree.nodes", [replacement]);
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
        assert.deepEqual(parent.getValues("nestedTree.nodes"), [replacement]);
        assert.ok(!container.querySelector("[data-test-item-editor]"), "a stale menu action opened an editor");
        assert.ok(!container.querySelector("[data-test-confirm-remove]"), "a stale menu action opened a removal dialog");
      });
    }

    await t.test("tree reordering uses the current parent tree rather than the displayed snapshot", async () => {
      const second: TreeNode = { ...other, id: "2", children: [] };
      const values = { ...defaults, nestedTree: { nodes: [...defaults.nestedTree.nodes, second] } };
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "nestedTree", values })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const move = container.querySelector<HTMLButtonElement>("[data-test-tree-move]");
      assert.ok(move);
      const start = container.querySelector<HTMLButtonElement>("[data-test-tree-drag-start]");
      assert.ok(start);
      await act(() => start.click());
      const refreshed: TreeNode = { ...latest, id: "1", children: [] };
      await act(() => parent.setValue("nestedTree.nodes", [refreshed, second]));
      await act(() => move.click());
      assert.deepEqual(parent.getValues("nestedTree.nodes"), [{ ...second, id: "1" }, { ...refreshed, id: "2" }]);
    });

    await t.test("dropping a removed tree node leaves its replacement in place", async () => {
      const second: TreeNode = { ...other, id: "2", children: [] };
      const values = { ...defaults, nestedTree: { nodes: [...defaults.nestedTree.nodes, second] } };
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "nestedTree", values })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const start = container.querySelector<HTMLButtonElement>("[data-test-tree-drag-start]");
      assert.ok(start);
      await act(() => start.click());
      const replacement: TreeNode = { ...latest, id: "2", children: [] };
      await act(() => {
        parent.setValue("nestedTree.nodes", defaults.nestedTree.nodes);
        parent.setValue("nestedTree.nodes", [...defaults.nestedTree.nodes, replacement]);
      });
      const move = container.querySelector<HTMLButtonElement>("[data-test-tree-move]");
      assert.ok(move);
      await act(() => move.click());
      assert.deepEqual(parent.getValues("nestedTree.nodes"), [...defaults.nestedTree.nodes, replacement]);
    });

    await t.test("a drop does not reorder against a replacement for its hovered tree node", async () => {
      const second: TreeNode = { ...other, id: "2", children: [] };
      const values = { ...defaults, nestedTree: { nodes: [...defaults.nestedTree.nodes, second] } };
      await act(() => root.render(createElement(Harness, { key: mountId++, name: "nestedTree", values })));
      const card = container.querySelector('[data-slot="card"]');
      assert.ok(card);
      await act(() => card.dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true })));
      const start = container.querySelector<HTMLButtonElement>("[data-test-tree-drag-start]");
      assert.ok(start);
      await act(() => start.click());
      const replacement: TreeNode = { ...latest, id: "1", children: [] };
      await act(() => {
        parent.setValue("nestedTree.nodes", [{ ...second, id: "1" }]);
        parent.setValue("nestedTree.nodes", [replacement, second]);
      });
      const move = container.querySelector<HTMLButtonElement>("[data-test-tree-move]");
      assert.ok(move);
      await act(() => move.click());
      assert.deepEqual(parent.getValues("nestedTree.nodes"), [replacement, second]);
    });
  } finally {
    await act(() => root.unmount());
    await server.close();
    dom.window.close();
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.MutationObserver = previousObserver;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
