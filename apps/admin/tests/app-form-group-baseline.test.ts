import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { useFormContext, type UseFormReturn } from "react-hook-form";
import { createServer } from "vite";
import type { AppFormProps } from "../src/common/form/types.ts";
import { z } from "zod";

test("grouped AppForm keeps an independent committed baseline", async (t) => {
  const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
    resolve: { alias: { "@admin": adminRoot } },
    esbuild: { jsx: "automatic" },
  });
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: "http://localhost" });
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const video = { reference: "asset.video", id: "clip" };
  type Item = { video: typeof video | null; title?: string; id?: string };
  type Values = { items: Item[] | null; title: string; tags?: string[]; metadata?: (Item & { tags?: string[] }) | null; asset?: Item | null; namedRows?: (Item | null | undefined)[] };
  const initial: Values = { items: [{ video }], title: "Initial" };
  const refreshed: Values = { ...initial, title: "Refreshed" };
  const container = document.getElementById("root")!;
  const root = createRoot(container);
  try {
    const [
      { AppForm },
      { bindAppFormLoader },
      { AppFormPublicationProvider },
      { useFormGroupContext },
    ] = await Promise.all([
      server.ssrLoadModule("/common/form/form.tsx"),
      server.ssrLoadModule("/common/form/app-form-load.ts"),
      server.ssrLoadModule("/common/form/registry-context.tsx"),
      server.ssrLoadModule("/common/form/form-group-context.tsx"),
    ]);
    bindAppFormLoader(async () => ({ controls: {}, columnValues: {} }));

    let methods: UseFormReturn<Values>;
    let group: { activeGroup?: string; setActiveGroup: (value: string) => void };
    function GroupControl() {
      methods = useFormContext<Values>();
      group = useFormGroupContext();
      return null;
    }
    const emptyControl = () => null;
    const controls = { "tab-group": GroupControl, array: emptyControl, input: emptyControl, object: emptyControl };
    const fields = [
      { key: "group", type: "tab-group", options: [{ value: "items", label: "Items" }, { value: "meta", label: "Metadata" }] },
      { name: "items", type: "array", label: "Items", group: "items" },
      { name: "tags", type: "array", label: "Tags", group: "items" },
      { name: "metadata", type: "object", label: "Metadata", group: "items" },
      { name: "asset.video", type: "input", label: "Video", group: "items" },
      { name: "namedRows.0.video", type: "input", label: "Row video", group: "items" },
      { name: "namedRows.0.title", type: "input", label: "Row title", group: "items" },
      { name: "title", type: "input", label: "Title", group: "meta" },
    ];
    const actions = [{ key: "reset", type: "reset", label: "Reset" }];
    const render = (
      key: string, defaultValues: Values, onSubmit?: (values: Values) => Promise<void>,
      options?: Pick<AppFormProps<Values>, "onValidate" | "resolver" | "schema" | "actions" | "onSubmitError" | "renderFieldActionBefore"> & { fields?: typeof fields },
    ) =>
      act(async () => {
        root.render(createElement(AppFormPublicationProvider, { ready: true, error: null },
          createElement(AppForm, { key, defaultValues, fields, controls, actions, onSubmit, ...options })));
      });
    const clear = () => act(() => methods.setValue("items.0.video", null));
    const submit = () => act(async () => {
      const form = container.querySelector("form");
      assert.ok(form);
      form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
    });

    await t.test("field and root errors do not rerender the form fields", async () => {
      let fieldRenders = 0;
      await render("isolated-errors", initial, undefined, {
        renderFieldActionBefore: () => { fieldRenders++; return null; },
      });
      const initialRenders = fieldRenders;
      assert.ok(initialRenders > 0);
      await act(() => methods.setError("items.0.video", { type: "validate", message: "Invalid video" }));
      assert.equal(fieldRenders, initialRenders);
      await act(() => methods.setError("root.server", { type: "server", message: "Save failed" }));
      assert.match(container.textContent ?? "", /Save failed/);
      assert.equal(fieldRenders, initialRenders);
      await act(() => methods.clearErrors("root"));
      assert.doesNotMatch(container.textContent ?? "", /Save failed/);
    });

    await t.test("switching tabs does not mark a nested edit as saved", async () => {
      await render("switch", initial);
      await clear();
      await act(() => group.setActiveGroup("meta"));
      assert.equal(group.activeGroup, "meta");
      await render("switch", refreshed);
      assert.deepEqual(methods.getValues(), { items: [{ video: null }], title: "Refreshed" });
    });

    await t.test("a defaults refresh merges a nested edit with refreshed fields on the same row", async () => {
      const first = { video, title: "Old row title" };
      const original = { ...initial, items: [first] };
      await render("nested-refresh", original);
      await clear();
      const incoming = { ...refreshed, items: [{ ...first, title: "Fresh row title" }] };
      await render("nested-refresh", incoming);
      assert.deepEqual(methods.getValues().items, [{ video: null, title: "Fresh row title" }]);
    });

    await t.test("a defaults refresh does not restore a removed object from a pending leaf edit", async () => {
      await render("removed-object", { ...initial, metadata: { video } });
      await act(() => methods.setValue("metadata.video", null));
      await render("removed-object", refreshed);
      assert.deepEqual(methods.getValues(), refreshed);
    });

    await t.test("a defaults refresh keeps a cleared array even when a row has a pending edit", async () => {
      await render("cleared-array", initial);
      await clear();
      await render("cleared-array", { ...refreshed, items: null });
      assert.equal(methods.getValues("items"), null);
    });

    await t.test("a defaults refresh keeps a cleared parent of a named leaf field", async () => {
      await render("cleared-leaf-parent", { ...initial, asset: { video } });
      await act(() => methods.setValue("asset.video", null));
      await render("cleared-leaf-parent", { ...refreshed, asset: null });
      assert.equal(methods.getValues("asset"), null);
    });

    for (const cleared of [null, undefined]) {
      await t.test(`a grouped submit preserves a named leaf parent cleared to ${cleared}`, async () => {
        let saved: Values | undefined;
        await render(`submit-cleared-parent-${cleared}`, { ...initial, asset: { video } }, async (values) => { saved = values; });
        await act(() => methods.setValue("asset", cleared));
        await act(() => group.setActiveGroup("meta"));
        await submit();
        assert.deepEqual(saved, { ...initial, asset: cleared });
      });
    }

    await t.test("a grouped submit preserves an emptied array with named leaf fields", async () => {
      let saved: Values | undefined;
      await render("submit-emptied-array", { ...initial, namedRows: [{ video }] }, async (values) => { saved = values; });
      await act(() => methods.setValue("namedRows", []));
      await submit();
      assert.deepEqual(saved?.namedRows, []);
    });

    await t.test("a grouped submit preserves a cleared row and keeps its neighboring row", async () => {
      const sibling = { video, title: "Keep this row" };
      let saved: Values | undefined;
      await render("submit-cleared-row", { ...initial, namedRows: [{ video }, sibling] }, async (values) => { saved = values; });
      await act(() => methods.setValue("namedRows.0", null));
      await submit();
      assert.deepEqual(saved?.namedRows, [null, sibling]);
    });

    await t.test("a grouped submit does not duplicate a row after a local array deletion", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      let saved: Values | undefined;
      await render("submit-array-deletion", { ...initial, namedRows: [first, second] }, async (values) => { saved = values; });
      await act(() => methods.setValue("namedRows", [second]));
      await submit();
      assert.deepEqual(saved?.namedRows, [second]);
    });

    await t.test("a local array insertion survives a defaults refresh when only leaves are declared", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      let saved: Values | undefined;
      const onSubmit = async (values: Values) => { saved = values; };
      await render("refresh-array-insertion", { ...initial, namedRows: [first] }, onSubmit);
      await act(() => methods.setValue("namedRows", [first, second]));
      const incoming = { ...first, title: "Refreshed first row" };
      await render("refresh-array-insertion", { ...refreshed, namedRows: [incoming] }, onSubmit);
      assert.deepEqual(methods.getValues("namedRows"), [incoming, second]);
      await submit();
      assert.deepEqual(saved?.namedRows, [incoming, second]);
    });

    await t.test("a grouped submit preserves a local row swap when only leaves are declared", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      let saved: Values | undefined;
      await render("submit-array-swap", { ...initial, namedRows: [first, second] }, async (values) => { saved = values; });
      await act(() => methods.setValue("namedRows", [second, first]));
      await submit();
      assert.deepEqual(saved?.namedRows, [second, first]);
    });

    await t.test("a saved structural edit does not grant later undeclared fields a submission path", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      let saved: Values | undefined;
      const onSubmit = async (values: Values) => { saved = values; };
      await render("submit-structure-once", { ...initial, namedRows: [first, second] }, onSubmit);
      await act(() => methods.setValue("namedRows", [second, first]));
      await render("submit-structure-once", { ...refreshed, namedRows: [first, second] }, onSubmit);
      await submit();
      assert.deepEqual(saved?.namedRows, [second, first]);
      await act(() => methods.setValue("namedRows.1.id", "Undeclared"));
      await submit();
      assert.deepEqual(saved?.namedRows, [second, first]);
    });

    await t.test("a local parent clear survives a defaults refresh and submits as cleared", async () => {
      let saved: Values | undefined;
      const onSubmit = async (values: Values) => { saved = values; };
      const asset = { video };
      await render("refresh-local-parent-clear", { ...initial, asset }, onSubmit);
      await act(() => methods.setValue("asset", null));
      await render("refresh-local-parent-clear", { ...refreshed, asset }, onSubmit);
      assert.equal(methods.getValues("asset"), null);
      await submit();
      assert.deepEqual(saved, { ...refreshed, asset: null });
    });

    await t.test("a defaults refresh resolves multiple named leaf edits against the same incoming row", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      let saved: Values | undefined;
      const onSubmit = async (values: Values) => { saved = values; };
      await render("named-row-move", { ...initial, namedRows: [first, second] }, onSubmit);
      await act(() => {
        methods.setValue("namedRows.0.video", null);
        methods.setValue("namedRows.0.title", "Local title");
      });
      const incoming = { ...refreshed, namedRows: [second, first] };
      const expected = [second, { video: null, title: "Local title" }];
      await render("named-row-move", incoming, onSubmit);
      assert.deepEqual(methods.getValues("namedRows"), expected);
      await render("named-row-move", { ...incoming, title: "Another refresh" }, onSubmit);
      assert.deepEqual(methods.getValues("namedRows"), expected);
      await submit();
      assert.deepEqual(saved?.namedRows, expected);
    });

    for (const kind of ["custom", "resolver"] as const) {
      await t.test(`a relocated leaf remains in the original group's ${kind} validation`, async () => {
        const first: Item = { video, title: "First row" };
        const second: Item = { video, title: "Second row" };
        const path = "namedRows.1.video";
        const message = `Video is required (${kind})`;
        let saves = 0;
        const onSubmit = async () => { saves += 1; };
        const validation: Pick<AppFormProps<Values>, "onValidate" | "resolver"> = kind === "custom" ? {
          onValidate: ({ values }) =>
            values.namedRows?.[1]?.video === null ? { path: "namedRows[1].video" as typeof path, message } : undefined,
        } : {
          resolver: (values) => values.namedRows?.[1]?.video === null
            ? { values: {}, errors: { namedRows: [undefined, { video: { type: "required", message } }] } }
            : { values, errors: {} },
        };
        const key = `validate-relocated-${kind}`;
        await render(key, { ...initial, namedRows: [first, second] }, onSubmit, validation);
        await act(() => methods.setValue("namedRows.0.video", null));
        const incoming = { ...refreshed, namedRows: [second, first] };
        await render(key, incoming, onSubmit, validation);
        await render(key, { ...incoming, title: "Another refresh" }, onSubmit, validation);
        await submit();
        assert.equal(saves, 0);
        assert.equal(methods.getFieldState(path).error?.message, message);
        assert.ok(container.textContent?.includes(message));
        await act(() => group.setActiveGroup("meta"));
        await submit();
        assert.equal(saves, 1);
      });
    }

    await t.test("an already declared destination does not erase the relocated field's original group", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      const message = "Video is required at its destination";
      let saves = 0;
      const onSubmit = async () => { saves += 1; };
      const validation: Pick<AppFormProps<Values>, "onValidate"> & { fields: typeof fields } = {
        fields: [...fields, { name: "namedRows.1.video", type: "input", label: "Second video", group: "meta" }],
        onValidate: ({ values }) => values.namedRows?.[1]?.video === null ? { path: "namedRows.1.video", message } : undefined,
      };
      await render("validate-declared-destination", { ...initial, namedRows: [first, second] }, onSubmit, validation);
      await act(() => methods.setValue("namedRows.0.video", null));
      await render("validate-declared-destination", { ...refreshed, namedRows: [second, first] }, onSubmit, validation);
      await submit();
      assert.equal(saves, 0);
      assert.ok(container.textContent?.includes(message));
    });

    for (const kind of ["custom", "resolver"] as const) {
      await t.test(`a cleared parent is checked in the named leaf's ${kind} validation`, async () => {
        const message = `Asset is required (${kind})`;
        let saves = 0;
        const validation: Pick<AppFormProps<Values>, "onValidate" | "resolver"> = kind === "custom" ? {
          onValidate: ({ values }) => values.asset === null ? { path: "asset", message } : undefined,
        } : {
          resolver: (values) => values.asset === null
            ? { values: {}, errors: { asset: { type: "required", message } } }
            : { values, errors: {} },
        };
        await render(`validate-cleared-parent-${kind}`, { ...initial, asset: { video } }, async () => { saves += 1; }, validation);
        await act(() => methods.setValue("asset", null));
        await submit();
        assert.equal(saves, 0);
        assert.equal(methods.getFieldState("asset").error?.message, message);
        assert.ok(container.textContent?.includes(message));
      });
    }

    for (const kind of ["custom", "resolver"] as const) {
      await t.test(`a parent ${kind} issue blocks the active group without including a sibling group's leaf errors`, async () => {
        const parentIssue = "Video and title are incompatible";
        const siblingIssue = "Title is invalid";
        let reportParent = true;
        let saves = 0;
        const extraFields = [...fields, { name: "asset.title", type: "input", group: "meta", label: "Asset title" }];
        const validation: Pick<AppFormProps<Values>, "onValidate" | "resolver"> & { fields: typeof fields } = kind === "custom" ? {
          fields: extraFields,
          onValidate: () => reportParent ? { path: "asset", message: parentIssue } : { path: "asset.title", message: siblingIssue },
        } : {
          fields: extraFields,
          resolver: () => ({
            values: {},
            errors: { asset: reportParent ? { type: "validate", message: parentIssue } : { title: { type: "validate", message: siblingIssue } } },
          }),
        };
        await render(`validate-parent-issue-${kind}`, { ...initial, asset: { video, title: "Title" } }, async () => { saves += 1; }, validation);
        await submit();
        assert.equal(saves, 0);
        assert.ok(container.textContent?.includes(parentIssue));
        reportParent = false;
        await submit();
        assert.equal(saves, 1);
        assert.ok(!container.textContent?.includes(parentIssue));
        await act(() => group.setActiveGroup("meta"));
        await submit();
        assert.equal(saves, 1);
        assert.equal(methods.getFieldState("asset.title").error?.message, siblingIssue);
      });
    }

    for (const change of ["defaults", "edit"]) {
      await t.test(`asynchronous validation rejects an outdated submission after a ${change === "defaults" ? "default refresh" : "local edit"}`, async () => {
        let finishValidation!: () => void;
        const pending = new Promise<void>((resolve) => { finishValidation = resolve; });
        const validated: Values[] = [];
        const saves: Values[] = [];
        const validation: Pick<AppFormProps<Values>, "onValidate"> = {
          onValidate: async ({ values }) => {
            validated.push(values);
            if (validated.length === 1) await pending;
          },
        };
        const onSubmit = async (values: Values) => { saves.push(values); };
        const key = `validation-change-${change}`;
        await render(key, initial, onSubmit, validation);
        await submit();
        assert.deepEqual(validated, [initial]);
        if (change === "defaults") await render(key, refreshed, onSubmit, validation);
        else await clear();
        const expected = change === "defaults" ? refreshed : { ...initial, items: [{ video: null }] };
        await act(async () => { finishValidation(); });
        assert.deepEqual(saves, []);
        assert.ok(container.textContent?.includes("Form values changed during validation"));
        await submit();
        assert.deepEqual(saves, [expected]);
      });
    }

    for (const freshError of [false, true]) {
      await t.test(`an outdated resolver result cannot overwrite ${freshError ? "a newer error" : "the replacement row"}`, async () => {
        const first: Item = { video, title: "First row" };
        const second: Item = { video, title: "Second row" };
        const path = "namedRows.0.video";
        const freshMessage = "Invalid video on the current row";
        let finishValidation!: () => void;
        const pending = new Promise<void>((resolve) => { finishValidation = resolve; });
        let calls = 0;
        let saves = 0;
        await render(`stale-row-error-${freshError}`, { ...initial, namedRows: [first, second] }, async () => { saves += 1; }, {
          resolver: async (values) => {
            const firstCall = ++calls === 1;
            if (firstCall) await pending;
            const message = firstCall ? "Invalid video on the old row" : freshMessage;
            return { values: {}, errors: { namedRows: [{ video: { type: "validate", message } }] } };
          },
        });
        await submit();
        await act(() => methods.setValue("namedRows", [second, first]));
        if (freshError) {
          await act(async () => { await methods.trigger(path); });
          assert.equal(methods.getFieldState(path).error?.message, freshMessage);
        }
        await act(async () => { finishValidation(); });
        assert.equal(saves, 0);
        assert.equal(methods.getFieldState(path).error?.message, freshError ? freshMessage : undefined);
        assert.deepEqual(methods.getValues("namedRows"), [second, first]);
      });
    }

    await t.test("an outdated successful resolver cannot start custom validation on the previous draft", async () => {
      let finishValidation!: () => void;
      const pending = new Promise<void>((resolve) => { finishValidation = resolve; });
      let calls = 0;
      let saves = 0;
      const checked: Values[] = [];
      await render("stale-resolver-skips-custom", initial, async () => { saves += 1; }, {
        resolver: async (values) => {
          if (++calls === 1) await pending;
          return { values, errors: {} };
        },
        onValidate: ({ values }) => { checked.push(values); },
      });
      await submit();
      await clear();
      await act(async () => { finishValidation(); });
      assert.equal(saves, 0);
      assert.deepEqual(checked, []);
      await submit();
      assert.equal(saves, 1);
      assert.deepEqual(checked, [{ ...initial, items: [{ video: null }] }]);
    });

    await t.test("an outdated custom issue cannot replace or clear a newer field error", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      const path = "namedRows.0.video";
      const freshMessage = "Current row issue";
      let finishValidation!: () => void;
      const pending = new Promise<void>((resolve) => { finishValidation = resolve; });
      let saves = 0;
      await render("stale-custom-row-error", { ...initial, namedRows: [first, second] }, async () => { saves += 1; }, {
        onValidate: async () => {
          await pending;
          return { path, message: "Previous row issue" };
        },
      });
      await submit();
      await act(() => {
        methods.setValue("namedRows", [second, first]);
        methods.setError(path, { type: "validate", message: freshMessage });
        methods.setError("root", { type: "validate", message: "Current draft issue" });
      });
      await act(async () => { finishValidation(); });
      assert.equal(saves, 0);
      assert.equal(methods.getFieldState(path).error?.message, freshMessage);
      assert.ok(container.textContent?.includes("Current draft issue"));
    });

    await t.test("a custom group action cannot advance using validation for an earlier draft", async () => {
      let finishValidation!: () => void;
      const pending = new Promise<void>((resolve) => { finishValidation = resolve; });
      let validations = 0;
      await render("action-stale-validation", initial, undefined, {
        onValidate: async () => { if (++validations === 1) await pending; },
        actions: [{
          key: "next", type: "button", label: "Next",
          onClick: async ({ validate, setActiveGroup }) => {
            if ((await validate()).valid) setActiveGroup("meta");
          },
        }],
      });
      const next = container.querySelector<HTMLButtonElement>("button");
      assert.ok(next);
      await act(() => next.click());
      assert.equal(validations, 1);
      await clear();
      await act(async () => { finishValidation(); });
      assert.equal(group.activeGroup, "items");
      await act(() => next.click());
      assert.equal(group.activeGroup, "meta");
    });

    await t.test("a queued edit between validation completion and saving cannot submit the earlier values", async () => {
      const saves: Values[] = [];
      let edited = false;
      await render("edit-at-validation-handoff", initial, async (values) => { saves.push(values); }, {
        onValidate: () => {
          queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => {
            if (!edited) {
              edited = true;
              methods.setValue("items.0.video", null);
            }
          })));
        },
      });
      await submit();
      assert.equal(edited, true);
      assert.deepEqual(saves, []);
      assert.deepEqual(methods.getValues("items"), [{ video: null }]);
      await submit();
      assert.deepEqual(saves, [{ ...initial, items: [{ video: null }] }]);
    });

    await t.test("the resolver validates the committed fallback for an unmounted grouped field", async () => {
      const original = { ...initial, asset: { video } };
      const seen: Values[] = [];
      let saved: Values | undefined;
      await render("resolver-merged-fallback", original, async (values) => { saved = values; }, {
        resolver: (values) => {
          seen.push(structuredClone(values));
          return values.asset?.video ? { values, errors: {} } : {
            values: {}, errors: { asset: { video: { type: "required", message: "Video is required" } } },
          };
        },
      });
      await act(() => methods.unregister("asset", { keepDefaultValue: true }));
      assert.equal(methods.getValues("asset"), undefined);
      await submit();
      assert.deepEqual(seen.at(-1), original);
      assert.deepEqual(saved, original);
    });

    await t.test("an undeclared live value cannot make an invalid grouped submission pass the resolver", async () => {
      const original = { ...initial, asset: { video: null } };
      const seen: Values[] = [];
      let saves = 0;
      const message = "Video needs a fallback";
      await render("resolver-filters-live-values", original, async () => { saves += 1; }, {
        resolver: (values) => {
          seen.push(structuredClone(values));
          return values.asset?.id ? { values, errors: {} } : {
            values: {}, errors: { asset: { video: { type: "validate", message } } },
          };
        },
      });
      await act(() => methods.setValue("asset.id", "Only in the live form"));
      await submit();
      assert.deepEqual(seen.at(-1), original);
      assert.equal(saves, 0);
      assert.equal(methods.getFieldState("asset.video").error?.message, message);
    });

    await t.test("a field trigger during an asynchronous grouped submission still validates the live draft", async () => {
      const original = { ...initial, asset: { video } };
      let finishValidation!: () => void;
      const pending = new Promise<void>((resolve) => { finishValidation = resolve; });
      const seen: Values[] = [];
      let saved: Values | undefined;
      await render("resolver-snapshot-isolation", original, async (values) => { saved = values; }, {
        resolver: async (values) => {
          seen.push(structuredClone(values));
          if (seen.length === 1) await pending;
          return { values, errors: {} };
        },
      });
      await act(() => methods.setValue("asset.id", "Only in the live form"));
      await submit();
      await act(async () => { await methods.trigger("asset.video"); });
      await act(async () => { finishValidation(); });
      assert.deepEqual(seen, [original, { ...original, asset: { video, id: "Only in the live form" } }]);
      assert.deepEqual(saved, original);
    });

    await t.test("a resolver's form-level error blocks a grouped submit", async () => {
      const message = "These values cannot be submitted together";
      let saves = 0;
      await render("resolver-root-error", initial, async () => { saves += 1; }, {
        resolver: () => ({ values: {}, errors: { root: { type: "validate", message } } }),
      });
      await submit();
      assert.equal(saves, 0);
      assert.ok(container.textContent?.includes(message));
    });

    await t.test("a resolver's named root error is visible when it blocks a grouped submit", async () => {
      const message = "Permission is required to save this draft";
      let saves = 0;
      let denied = true;
      await render("resolver-named-root-error", initial, async () => { saves += 1; }, {
        resolver: (values) => denied ? { values: {}, errors: { root: { permission: { type: "validate", message } } } } : { values, errors: {} },
      });
      await submit();
      assert.equal(saves, 0);
      assert.ok(container.textContent?.includes(message));
      denied = false;
      await submit();
      assert.equal(saves, 1);
      assert.ok(!container.textContent?.includes(message));
    });

    await t.test("a Zod array-level issue is visible when its grouped row fields are validated", async () => {
      const message = "At least two rows are required";
      let saves = 0;
      await render("validate-array-parent", { ...initial, namedRows: [{ video }] }, async () => { saves += 1; }, {
        schema: z.object({ namedRows: z.array(z.object({ video: z.unknown() })).min(2, message) }),
      });
      await submit();
      assert.equal(saves, 0);
      assert.ok(container.textContent?.includes(message));
    });

    await t.test("a missing array cannot bypass the schema error for its grouped row fields", async () => {
      const message = "The list is missing";
      let saves = 0;
      await render("validate-missing-array-parent", initial, async () => { saves += 1; }, {
        schema: z.object({ namedRows: z.array(z.object({ video: z.unknown() }), { error: message }) }),
      });
      await submit();
      assert.equal(saves, 0);
      assert.ok(container.textContent?.includes(message));
    });

    for (const failure of ["throw", "reject"] as const) {
      await t.test(`a resolver ${failure} blocks a grouped submit and the next attempt can recover`, async () => {
        let attempts = 0;
        let saves = 0;
        const outcomes: unknown[] = [];
        const message = failure === "throw" ? "Could not check the draft" : "Custom form validation failed";
        await render(`resolver-${failure}-recovery`, initial, async () => { saves += 1; }, {
          resolver: (values) => {
            if (++attempts !== 1) return { values, errors: {} };
            if (failure === "throw") throw new Error(message);
            return Promise.reject("Validation service unavailable");
          },
          actions: [{
            key: "save", type: "button", label: "Save draft",
            onClick: async ({ submit: save }) => {
              try { outcomes.push(await save()); }
              catch (error) { outcomes.push(error); }
            },
          }],
        });
        const button = container.querySelector<HTMLButtonElement>("button");
        assert.ok(button);
        await act(() => button.click());
        assert.deepEqual(outcomes, [false]);
        assert.equal(saves, 0);
        assert.ok(container.textContent?.includes(message));
        await act(() => button.click());
        assert.deepEqual(outcomes, [false, true]);
        assert.equal(saves, 1);
        assert.ok(!container.textContent?.includes(message));
      });
    }

    await t.test("a standalone field trigger does not consider a resolver failure valid", async () => {
      const message = "Could not check the video field";
      let attempts = 0;
      await render("resolver-field-recovery", { ...initial, asset: { video } }, undefined, {
        resolver: (values) => {
          if (++attempts === 1) throw new Error(message);
          return { values, errors: {} };
        },
      });
      await act(async () => {
        assert.equal(await methods.trigger("asset.video"), false);
        assert.equal(methods.getFieldState("asset.video").error?.message, message);
        assert.equal(await methods.trigger("asset.video"), true);
        assert.equal(methods.getFieldState("asset.video").error, undefined);
      });
    });

    for (const earlier of ["asset.video", "asset"] as const) {
      await t.test(`a later leaf validation keeps its error when the earlier ${earlier} validation finishes last`, async () => {
        const leaf = "asset.video";
        const message = "Result of the later validation";
        let finishEarlier!: () => void;
        const pending = new Promise<void>((resolve) => { finishEarlier = resolve; });
        let calls = 0;
        await render(`standalone-validation-order-${earlier}`, { ...initial, asset: { video } }, undefined, {
          resolver: async (values) => {
            if (++calls === 1) {
              await pending;
              return { values, errors: {} };
            }
            return { values: {}, errors: { asset: { video: { type: "validate", message } } } };
          },
        });
        await act(() => { methods.register(leaf); });
        let oldRequest!: Promise<boolean>;
        await act(() => { oldRequest = methods.trigger(earlier); });
        await act(async () => { assert.equal(await methods.trigger(leaf), false); });
        assert.equal(methods.getFieldState(leaf).error?.message, message);
        await act(async () => { finishEarlier(); await oldRequest; });
        assert.equal(methods.getFieldState(leaf).error?.message, message);
      });
    }

    for (const parent of ["asset", "namedRows.0"] as const) {
      await t.test(`an unregistered parent trigger preserves the newer error under ${parent}`, async () => {
        const leaf = `${parent}.video` as const;
        const message = "The later leaf check failed";
        let finishEarlier!: () => void;
        const pending = new Promise<void>((resolve) => { finishEarlier = resolve; });
        let calls = 0;
        await render(`unregistered-validation-parent-${parent}`, { ...initial, asset: { video }, namedRows: [{ video }] }, undefined, {
          resolver: async (values) => {
            if (++calls === 1) {
              await pending;
              return { values, errors: {} };
            }
            const error = { type: "validate" as const, message };
            return { values: {}, errors: parent === "asset"
              ? { asset: { video: error } }
              : { namedRows: [{ video: error }] } };
          },
        });
        let oldRequest!: Promise<boolean>;
        await act(() => { oldRequest = methods.trigger(parent); });
        await act(async () => { assert.equal(await methods.trigger(leaf), false); });
        assert.equal(methods.getFieldState(leaf).error?.message, message);
        await act(async () => { finishEarlier(); assert.equal(await oldRequest, false); });
        assert.equal(methods.getFieldState(leaf).error?.message, message);
      });
    }

    await t.test("validating a parent and child together keeps the child error in either order", async () => {
      const message = "Invalid child field";
      await render("unregistered-parent-with-child", { ...initial, asset: { video } }, undefined, {
        resolver: () => ({ values: {}, errors: { asset: { video: { type: "validate", message } } } }),
      });
      for (const paths of [["asset.video", "title", "asset"], ["asset", "title", "asset.video"]] as const) {
        await act(async () => { assert.equal(await methods.trigger([...paths]), false); });
        assert.equal(methods.getFieldState("asset.video").error?.message, message);
      }
    });

    await t.test("a full-form trigger overlaps a later check of an unregistered field", async () => {
      const leaf = "asset.video";
      const message = "The later field check failed";
      let finishEarlier!: () => void;
      const pending = new Promise<void>((resolve) => { finishEarlier = resolve; });
      let calls = 0;
      await render("full-validation-with-unregistered-field", { ...initial, asset: { video } }, undefined, {
        resolver: async (values) => {
          if (++calls === 1) {
            await pending;
            return { values, errors: {} };
          }
          return { values: {}, errors: { asset: { video: { type: "validate", message } } } };
        },
      });
      await act(() => { methods.register("title"); });
      let oldRequest!: Promise<boolean>;
      await act(() => { oldRequest = methods.trigger(); });
      await act(async () => { assert.equal(await methods.trigger(leaf), false); });
      assert.equal(methods.getFieldState(leaf).error?.message, message);
      await act(async () => { finishEarlier(); });
      assert.equal(await oldRequest, false);
      assert.equal(methods.getFieldState(leaf).error?.message, message);
    });

    await t.test("a pending submit cannot replace a later error for the same field values", async () => {
      const leaf = "asset.video";
      const message = "The later field check failed";
      let finishEarlier!: () => void;
      const pending = new Promise<void>((resolve) => { finishEarlier = resolve; });
      let calls = 0;
      let saves = 0;
      await render("submit-with-newer-field-error", { ...initial, asset: { video } }, async () => { saves += 1; }, {
        resolver: async (values) => {
          if (++calls === 1) await pending;
          else if (calls === 2) return { values: {}, errors: { asset: { video: { type: "validate", message } } } };
          return { values, errors: {} };
        },
      });
      await submit();
      await act(async () => { assert.equal(await methods.trigger(leaf), false); });
      assert.equal(methods.getFieldState(leaf).error?.message, message);
      await act(async () => { finishEarlier(); });
      assert.equal(methods.getFieldState(leaf).error?.message, message);
      assert.equal(saves, 0);
      await submit();
      assert.equal(saves, 1);
    });

    await t.test("an older field trigger cannot report success while a new check is still pending", async () => {
      const leaf = "asset.video";
      let finishEarlier!: () => void;
      let finishLater!: () => void;
      const earlier = new Promise<void>((resolve) => { finishEarlier = resolve; });
      const later = new Promise<void>((resolve) => { finishLater = resolve; });
      let calls = 0;
      await render("standalone-pending-validation-order", { ...initial, asset: { video } }, undefined, {
        resolver: async (values) => {
          if (++calls === 1) {
            await earlier;
            return { values, errors: {} };
          }
          await later;
          return { values: {}, errors: { asset: { video: { type: "validate", message: "Current check failed" } } } };
        },
      });
      let oldRequest!: Promise<boolean>;
      let newRequest!: Promise<boolean>;
      await act(() => { oldRequest = methods.trigger(leaf); });
      await act(() => { newRequest = methods.trigger(leaf); });
      let oldResult = true;
      let newResult = true;
      await act(async () => { finishEarlier(); oldResult = await oldRequest; });
      await act(async () => { finishLater(); newResult = await newRequest; });
      assert.equal(oldResult, false);
      assert.equal(newResult, false);
      assert.equal(methods.getFieldState(leaf).error?.message, "Current check failed");
    });

    await t.test("standalone validation cannot attach an error to a replacement row", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      const leaf = "namedRows.0.video";
      let finishValidation!: () => void;
      const pending = new Promise<void>((resolve) => { finishValidation = resolve; });
      await render("standalone-validation-reorder", { ...initial, namedRows: [first, second] }, undefined, {
        resolver: async () => {
          await pending;
          return { values: {}, errors: { namedRows: [{ video: { type: "validate", message: "Error for the original row" } }] } };
        },
      });
      let validation!: Promise<boolean>;
      await act(() => { validation = methods.trigger(leaf); });
      await act(() => methods.setValue("namedRows", [second, first]));
      await act(async () => { finishValidation(); assert.equal(await validation, false); });
      assert.equal(methods.getFieldState(leaf).error, undefined);
      assert.deepEqual(methods.getValues("namedRows"), [second, first]);
    });

    await t.test("a validation on another field does not supersede an independent pending result", async () => {
      const leaf = "asset.video";
      const message = "Video issue";
      let finishVideo!: () => void;
      const pending = new Promise<void>((resolve) => { finishVideo = resolve; });
      await render("standalone-independent-validation", { ...initial, asset: { video } }, undefined, {
        resolver: async (values, _context, options) => {
          if (!options.names?.includes(leaf)) return { values, errors: {} };
          await pending;
          return { values: {}, errors: { asset: { video: { type: "validate", message } } } };
        },
      });
      let validation!: Promise<boolean>;
      await act(() => { validation = methods.trigger(leaf); });
      await act(async () => { assert.equal(await methods.trigger("title"), true); });
      await act(async () => { finishVideo(); assert.equal(await validation, false); });
      assert.equal(methods.getFieldState(leaf).error?.message, message);
    });

    await t.test("a failing submission error mapper falls back to the original failure and permits retry", async () => {
      const message = "Could not save the draft";
      const outcomes: unknown[] = [];
      let attempts = 0;
      await render("submission-error-mapper-recovery", initial, async () => {
        if (++attempts === 1) throw new Error(message);
      }, {
        onSubmitError: () => { throw new Error("Could not map the failure"); },
        actions: [{
          key: "save", type: "button", label: "Save draft",
          onClick: async ({ submit: save }) => {
            try { outcomes.push(await save()); }
            catch (error) { outcomes.push(error); }
          },
        }],
      });
      const button = container.querySelector<HTMLButtonElement>("button");
      assert.ok(button);
      await act(() => button.click());
      assert.deepEqual(outcomes, [false]);
      assert.ok(container.textContent?.includes(message));
      await act(() => button.click());
      assert.deepEqual(outcomes, [false, true]);
      assert.ok(!container.textContent?.includes(message));
    });

    await t.test("a failed save does not attach a previous row error to its replacement after refresh", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      const message = "The submitted video could not be saved";
      let rejectSave!: (error: Error) => void;
      const pending = new Promise<void>((_resolve, reject) => { rejectSave = reject; });
      const sent: Values[] = [];
      const onSubmit = async (values: Values) => {
        sent.push(values);
        if (sent.length === 1) await pending;
      };
      const validation: Pick<AppFormProps<Values>, "onSubmitError"> = {
        onSubmitError: () => ({ path: "namedRows.0.video", message }),
      };
      await render("failed-save-after-reorder", { ...initial, namedRows: [first, second] }, onSubmit, validation);
      await submit();
      assert.deepEqual(sent[0]?.namedRows, [first, second]);
      const incoming = { ...refreshed, namedRows: [second, first] };
      await render("failed-save-after-reorder", incoming, onSubmit, validation);
      await act(async () => { rejectSave(new Error("Request rejected")); });
      assert.equal(methods.getFieldState("namedRows.0.video").error, undefined);
      assert.ok(container.textContent?.includes(message));
      await submit();
      assert.deepEqual(sent[1], incoming);
    });

    await t.test("a Zod cross-field issue without a path blocks and explains a grouped submit", async () => {
      const message = "Choose a different title for this list";
      let saves = 0;
      await render("schema-root-error", initial, async () => { saves += 1; }, {
        schema: z.object({ title: z.string() }).refine((values) => values.title !== initial.title, { message }),
      });
      await submit();
      assert.equal(saves, 0);
      assert.ok(container.textContent?.includes(message));
      await act(() => methods.setValue("title", "New title"));
      await submit();
      assert.equal(saves, 1);
      assert.ok(!container.textContent?.includes(message));
    });

    await t.test("a saved relocated leaf is not submitted as an undeclared field in later edits", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      let saved: Values | undefined;
      const onSubmit = async (values: Values) => { saved = values; };
      await render("submit-relocated-once", { ...initial, namedRows: [first, second] }, onSubmit);
      await act(() => methods.setValue("namedRows.0.video", null));
      await render("submit-relocated-once", { ...refreshed, namedRows: [second, first] }, onSubmit);
      await submit();
      const expected = [second, { ...first, video: null }];
      assert.deepEqual(saved?.namedRows, expected);
      await act(() => methods.setValue("namedRows.1.video", { ...video, id: "Undeclared" }));
      await submit();
      assert.deepEqual(saved?.namedRows, expected);
    });

    await t.test("an edit to a relocated leaf during submission remains pending for the next save", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      let finishSave!: () => void;
      const pending = new Promise<void>((resolve) => { finishSave = resolve; });
      const submissions: Values[] = [];
      const onSubmit = async (values: Values) => {
        submissions.push(values);
        if (submissions.length === 1) await pending;
      };
      await render("submit-relocated-pending", { ...initial, namedRows: [first, second] }, onSubmit);
      await act(() => methods.setValue("namedRows.0.video", null));
      await render("submit-relocated-pending", { ...refreshed, namedRows: [second, first] }, onSubmit);
      await submit();
      assert.deepEqual(submissions[0]?.namedRows, [second, { ...first, video: null }]);
      const later = { ...video, id: "Changed during save" };
      await act(() => methods.setValue("namedRows.1.video", later));
      await act(async () => { finishSave(); });
      await submit();
      assert.deepEqual(submissions[1]?.namedRows, [second, { ...first, video: later }]);
    });

    await t.test("a defaults refresh keeps a new object created in an empty draft", async () => {
      await render("created-object", { ...initial, metadata: null });
      await act(() => methods.setValue("metadata", { video }));
      await render("created-object", { ...refreshed, metadata: null });
      assert.deepEqual(methods.getValues("metadata"), { video });
    });

    await t.test("a defaults refresh applies a pending field edit to the matching row after reordering", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video: { ...video, id: "other" }, title: "Second row" };
      await render("nested-move", { ...initial, items: [first, second] });
      await clear();
      await render("nested-move", { ...refreshed, items: [second, first] });
      assert.deepEqual(methods.getValues().items, [second, { ...first, video: null }]);
    });

    await t.test("a defaults refresh keeps a pending edit on a swapped row while refreshing a separate row", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      const third: Item = { video, title: "Third row" };
      const updated = { ...third, title: "Refreshed third row" };
      await render("swap-and-refresh", { ...initial, items: [first, second, third] });
      await clear();
      await render("swap-and-refresh", { ...refreshed, items: [second, first, updated] });
      assert.deepEqual(methods.getValues().items, [second, { ...first, video: null }, updated]);
    });

    await t.test("a local swap preserves both independent field edits to a stationary row", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      const third: Item = { video, title: "Third row" };
      const updated = { ...third, title: "Refreshed third row" };
      await render("local-swap-and-refresh", { ...initial, items: [first, second, third] });
      await act(() => methods.setValue("items", [second, first, { ...third, video: null }]));
      await render("local-swap-and-refresh", { ...refreshed, items: [first, second, updated] });
      assert.deepEqual(methods.getValues().items, [second, first, { ...updated, video: null }]);
    });

    await t.test("a defaults refresh keeps other values in a scalar array", async () => {
      await render("scalar-refresh", { ...initial, tags: ["first", "second"] });
      await act(() => methods.setValue("tags.0", "edited"));
      await render("scalar-refresh", { ...refreshed, tags: ["first", "refreshed"] });
      assert.deepEqual(methods.getValues("tags"), ["edited", "refreshed"]);
    });

    await t.test("a defaults refresh keeps edits to existing rows when a draft adds a row", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video: null, title: "Second row" };
      await render("append-refresh", { ...initial, items: [first] });
      await act(() => methods.setValue("items", [first, second]));
      const updated = { ...first, title: "Refreshed first row" };
      await render("append-refresh", { ...refreshed, items: [updated] });
      assert.deepEqual(methods.getValues("items"), [updated, second]);
    });

    for (const reorderedBy of ["parent", "local", "both", "both differently"] as const) {
      await t.test(`a defaults refresh merges both insertions when reordered by ${reorderedBy}`, async () => {
        const first: Item = { id: "1", video, title: "First row" };
        const second: Item = { id: "2", video, title: "Second row" };
        const third: Item = { id: "3", video, title: "Third row" };
        const added: Item = { video: null, title: "Local insertion" };
        const parent: Item = { video, title: "Parent insertion" };
        const numberItems = (items: Item[]) => items.map((item, index) => ({ ...item, id: String(index + 1) }));
        const key = `merge-insertions-with-${reorderedBy}-reorder`;
        await render(key, { ...initial, items: [first, second, third] });
        const localItems = reorderedBy === "parent" ? [first, second, third, added] : [second, added, first, third];
        const incoming = reorderedBy === "local" ? [first, second, third, parent]
          : reorderedBy === "both differently" ? [third, parent, second, first]
          : [second, parent, first, third];
        await act(() => methods.setValue("items", numberItems(localItems)));
        await render(key, { ...refreshed, items: numberItems(incoming) });
        const expected = reorderedBy === "parent" ? [second, parent, first, third, added]
          : reorderedBy === "local" ? [second, added, first, third, parent]
          : reorderedBy === "both" ? [second, parent, added, first, third]
          : [parent, second, added, first, third];
        assert.deepEqual(methods.getValues("items"), numberItems(expected));
      });
    }

    await t.test("a defaults refresh keeps a separate row update when the draft inserts and edits", async () => {
      const first: Item = { video, title: "Edited locally" };
      const second: Item = { video, title: "Edited by incoming defaults" };
      const added: Item = { video: null, title: "Inserted locally" };
      const edited = { ...first, video: null };
      const updated = { ...second, title: "Incoming title" };
      await render("insert-edit-refresh", { ...initial, items: [first, second] });
      await act(() => methods.setValue("items", [added, edited, second]));
      await render("insert-edit-refresh", { ...refreshed, items: [first, updated] });
      assert.deepEqual(methods.getValues("items"), [added, edited, updated]);
    });

    await t.test("ambiguous duplicate rows do not discard a uniquely matched row update", async () => {
      const duplicate: Item = { video, title: "Duplicate" };
      const unique: Item = { video, title: "Unique" };
      const added: Item = { video: null, title: "Inserted locally" };
      const updated = { ...unique, title: "Incoming title" };
      await render("duplicate-refresh", { ...initial, items: [duplicate, duplicate, unique] });
      await act(() => methods.setValue("items", [added, duplicate, duplicate, unique]));
      await render("duplicate-refresh", { ...refreshed, items: [{ ...duplicate, video: null }, duplicate, updated] });
      assert.deepEqual(methods.getValues("items"), [added, duplicate, duplicate, updated]);
    });

    await t.test("a local copy does not inherit a refresh that cannot be matched to either copy", async () => {
      const first: Item = { video, title: "Copied" };
      const second: Item = { video, title: "Unique" };
      const updated = { ...second, title: "Incoming title" };
      await render("copy-refresh", { ...initial, items: [first, second] });
      await act(() => methods.setValue("items", [first, second, first]));
      await render("copy-refresh", { ...refreshed, items: [{ ...first, video: null }, updated] });
      assert.deepEqual(methods.getValues("items"), [first, updated, first]);
    });

    await t.test("a defaults refresh keeps edits to a retained row after a draft deletes and renumbers", async () => {
      const first: Item = { id: "1", video, title: "First row" };
      const second: Item = { id: "2", video: null, title: "Second row" };
      await render("delete-refresh", { ...initial, items: [first, second] });
      await act(() => methods.setValue("items", [{ ...second, id: "1" }]));
      const updated = { ...second, title: "Refreshed second row" };
      await render("delete-refresh", { ...refreshed, items: [first, updated] });
      assert.deepEqual(methods.getValues("items"), [{ ...updated, id: "1" }]);
    });

    await t.test("a defaults refresh preserves separate insertions and renumbers the merged rows", async () => {
      const first: Item = { id: "1", video, title: "First row" };
      const local: Item = { id: "1", video: null, title: "Local row" };
      const incoming: Item = { id: "2", video: null, title: "Incoming row" };
      await render("independent-insertions", { ...initial, items: [first] });
      await act(() => methods.setValue("items", [local, { ...first, id: "2" }]));
      await render("independent-insertions", { ...refreshed, items: [first, incoming] });
      assert.deepEqual(methods.getValues("items"), [local, { ...first, id: "2" }, { ...incoming, id: "3" }]);
    });

    await t.test("a defaults refresh combines a local deletion with an incoming insertion", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video: null, title: "Second row" };
      const incoming: Item = { video: null, title: "Incoming row" };
      await render("independent-delete-insert", { ...initial, items: [first, second] });
      await act(() => methods.setValue("items", [second]));
      await render("independent-delete-insert", { ...refreshed, items: [first, incoming, second] });
      assert.deepEqual(methods.getValues("items"), [incoming, second]);
    });

    await t.test("a local insertion does not restore a row removed by refreshed defaults", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video: null, title: "Second row" };
      const local: Item = { video: null, title: "Local row" };
      await render("independent-insert-delete", { ...initial, items: [first, second] });
      await act(() => methods.setValue("items", [first, second, local]));
      await render("independent-insert-delete", { ...refreshed, items: [second] });
      assert.deepEqual(methods.getValues("items"), [second, local]);
    });

    await t.test("a defaults refresh does not duplicate an insertion that is already present", async () => {
      const first: Item = { video, title: "First row" };
      const shared: Item = { video: null, title: "Shared row" };
      const local: Item = { video: null, title: "Local row" };
      const incoming: Item = { video: null, title: "Incoming row" };
      await render("shared-insertion", { ...initial, items: [first] });
      await act(() => methods.setValue("items", [first, shared, local]));
      await render("shared-insertion", { ...refreshed, items: [first, shared, incoming] });
      assert.deepEqual(methods.getValues("items"), [first, shared, incoming, local]);
      await render("shared-insertion", { ...refreshed, title: "Next refresh", items: [first, shared, incoming] });
      assert.deepEqual(methods.getValues("items"), [first, shared, incoming, local]);
    });

    await t.test("a defaults refresh keeps deletions of different rows on both sides", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video: null, title: "Second row" };
      const third: Item = { video: null, title: "Third row" };
      await render("independent-deletions", { ...initial, items: [first, second, third] });
      await act(() => methods.setValue("items", [second, third]));
      await render("independent-deletions", { ...refreshed, items: [first, second] });
      assert.deepEqual(methods.getValues("items"), [second]);
    });

    await t.test("deleting a local row preserves the incoming order of retained rows", async () => {
      const first: Item = { id: "1", video, title: "First row" };
      const second: Item = { id: "2", video: null, title: "Second row" };
      const third: Item = { id: "3", video: null, title: "Third row" };
      await render("delete-and-reorder", { ...initial, items: [first, second, third] });
      await act(() => methods.setValue("items", [first, { ...third, id: "2" }]));
      await render("delete-and-reorder", { ...refreshed, items: [{ ...third, id: "1" }, second, { ...first, id: "3" }] });
      assert.deepEqual(methods.getValues("items"), [{ ...third, id: "1" }, { ...first, id: "2" }]);
    });

    await t.test("reordering local rows preserves an insertion in refreshed defaults", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video: null, title: "Second row" };
      const incoming: Item = { video: null, title: "Incoming row" };
      await render("reorder-and-insert", { ...initial, items: [first, second] });
      await act(() => methods.setValue("items", [second, first]));
      await render("reorder-and-insert", { ...refreshed, items: [first, second, incoming] });
      assert.deepEqual(methods.getValues("items"), [second, first, incoming]);
    });

    await t.test("a local insertion stays anchored when refreshed defaults reorder the rows", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video: null, title: "Second row" };
      const local: Item = { video: null, title: "Local row" };
      await render("insert-and-reorder", { ...initial, items: [first, second] });
      await act(() => methods.setValue("items", [first, local, second]));
      await render("insert-and-reorder", { ...refreshed, items: [second, first] });
      assert.deepEqual(methods.getValues("items"), [local, second, first]);
    });

    await t.test("a later leaf edit cannot mutate the last submitted values", async () => {
      let sent: Values | undefined;
      const onSubmit = async (values: Values) => { sent = values; };
      await render("submit", initial, onSubmit);
      await submit();
      assert.deepEqual(sent, initial);
      await clear();
      await render("submit", refreshed, onSubmit);
      assert.deepEqual(sent, initial);
      assert.deepEqual(methods.getValues(), { items: [{ video: null }], title: "Refreshed" });
    });

    await t.test("resolver and submit callback mutations stay out of the committed snapshot", async () => {
      const original: Values = { ...initial, items: [{ video, title: "Original" }] };
      const originalRow = original.items![0]!;
      let submitted: Values | undefined;
      await render("isolated-submission-payload", original, async (values) => {
        submitted = values;
        assert.equal(values.items?.[0]?.title, "Original");
        values.items![0]!.title = "Changed by submit callback";
      }, {
        resolver: (values) => {
          values.items![0]!.title = "Changed by resolver";
          return { values, errors: {} };
        },
      });
      await submit();
      assert.equal(submitted?.items?.[0]?.title, "Changed by submit callback");
      const reset = container.querySelector<HTMLButtonElement>("button");
      assert.ok(reset);
      await act(() => reset.click());
      assert.deepEqual(methods.getValues("items"), [originalRow]);
    });

    await t.test("reset uses a baseline separate from future edits", async () => {
      await render("reset", initial);
      await clear();
      const button = container.querySelector("button");
      assert.ok(button);
      await act(() => button.click());
      assert.deepEqual(methods.getValues(), initial);
      await clear();
      await render("reset", refreshed);
      assert.deepEqual(methods.getValues(), { items: [{ video: null }], title: "Refreshed" });
    });

    await t.test("a grouped reset returns to the last saved values before new defaults arrive", async () => {
      const sent: Values[] = [];
      await render("reset-after-save", initial, async (values) => { sent.push(values); });
      await clear();
      await submit();
      const saved = { ...initial, items: [{ video: null }] };
      assert.deepEqual(sent[0], saved);
      await act(() => methods.setValue("items.0.video", { ...video, id: "New unsaved video" }));
      const reset = container.querySelector<HTMLButtonElement>("button");
      assert.ok(reset);
      await act(() => reset.click());
      assert.deepEqual(methods.getValues(), saved);
      await submit();
      assert.deepEqual(sent[1], saved);
    });

    await t.test("a save finishing after refreshed defaults does not reinstate the old baseline", async () => {
      let finishSave!: () => void;
      const pending = new Promise<void>((resolve) => { finishSave = resolve; });
      const onSubmit = () => pending;
      await render("pending", initial, onSubmit);
      await submit();
      await render("pending", refreshed, onSubmit);
      await act(async () => { finishSave(); });
      await render("pending", { ...refreshed, title: "Latest" }, onSubmit);
      assert.deepEqual(methods.getValues(), { ...refreshed, title: "Latest" });
    });

    await t.test("a completed save acknowledges its edited fields after an unrelated defaults refresh", async () => {
      let finishSave!: () => void;
      const pending = new Promise<void>((resolve) => { finishSave = resolve; });
      const sent: Values[] = [];
      const onSubmit = async (values: Values) => {
        sent.push(values);
        if (sent.length === 1) await pending;
      };
      await render("save-across-refresh", initial, onSubmit);
      await clear();
      await submit();
      assert.deepEqual(sent[0]?.items, [{ video: null }]);
      await render("save-across-refresh", refreshed, onSubmit);
      await act(async () => { finishSave(); });
      const incoming = { ...refreshed, items: [{ video: { ...video, id: "New parent video" } }] };
      await render("save-across-refresh", incoming, onSubmit);
      assert.deepEqual(methods.getValues(), incoming);
      await submit();
      assert.deepEqual(sent[1], incoming);
    });

    await t.test("a completed save keeps refreshed sibling fields and resets later edits to the saved value", async () => {
      let finishSave!: () => void;
      const pending = new Promise<void>((resolve) => { finishSave = resolve; });
      const onSubmit = () => pending;
      const original = { ...initial, items: [{ video, title: "Original row title" }] };
      await render("save-and-sibling-refresh", original, onSubmit);
      await clear();
      await submit();
      const incoming = { ...refreshed, items: [{ video, title: "Refreshed row title" }] };
      await render("save-and-sibling-refresh", incoming, onSubmit);
      const later = { ...video, id: "Changed during save" };
      await act(() => methods.setValue("items.0.video", later));
      await act(async () => { finishSave(); });
      assert.deepEqual(methods.getValues("items"), [{ ...incoming.items[0], video: later }]);
      const reset = container.querySelector<HTMLButtonElement>("button");
      assert.ok(reset);
      await act(() => reset.click());
      assert.deepEqual(methods.getValues(), { ...incoming, items: [{ ...incoming.items[0], video: null }] });
    });

    await t.test("a completed save stops masking a newer value on the same field", async () => {
      let finishSave!: () => void;
      const pending = new Promise<void>((resolve) => { finishSave = resolve; });
      const sent: Values[] = [];
      const onSubmit = async (values: Values) => {
        sent.push(values);
        if (sent.length === 1) await pending;
      };
      await render("save-acknowledges-conflicting-field", initial, onSubmit);
      await clear();
      await submit();
      const incoming = { ...refreshed, items: [{ video: { ...video, id: "Refreshed video" } }] };
      await render("save-acknowledges-conflicting-field", incoming, onSubmit);
      assert.deepEqual(methods.getValues("items"), [{ video: null }]);
      await act(async () => { finishSave(); });
      assert.deepEqual(methods.getValues(), incoming);
      await submit();
      assert.deepEqual(sent[1], incoming);
    });

    for (const childFirst of [false, true]) {
      await t.test(`a save merges overlapping parent and child fields once (${childFirst ? "child first" : "parent first"})`, async () => {
        let finishSave!: () => void;
        const pending = new Promise<void>((resolve) => { finishSave = resolve; });
        const sent: Values[] = [];
        const onSubmit = async (values: Values) => {
          sent.push(values);
          if (sent.length === 1) await pending;
        };
        const child = { name: "metadata.tags", type: "array", label: "Nested tags", group: "items" };
        const options = { fields: childFirst ? [child, ...fields] : [...fields, child] };
        const key = `save-overlapping-fields-${childFirst}`;
        await render(key, { ...initial, metadata: { video, tags: ["Original"] } }, onSubmit, options);
        await act(() => methods.setValue("metadata.tags", ["Original", "Local addition"]));
        await submit();
        assert.deepEqual(sent[0]?.metadata?.tags, ["Original", "Local addition"]);
        await render(key, { ...refreshed, metadata: { video, tags: ["Parent value"] } }, onSubmit, options);
        assert.deepEqual(methods.getValues("metadata.tags"), ["Parent value", "Local addition"]);
        await act(async () => { finishSave(); });
        const reset = container.querySelector<HTMLButtonElement>("button");
        assert.ok(reset);
        await act(() => reset.click());
        assert.deepEqual(methods.getValues("metadata.tags"), ["Parent value", "Local addition"]);
      });
    }

    await t.test("a covered child keeps its original group after refresh and a save acknowledgment", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      let finishSave!: () => void;
      const pending = new Promise<void>((resolve) => { finishSave = resolve; });
      const sent: Values[] = [];
      let rejectLater = true;
      const later = { ...video, id: "Local later value" };
      const onSubmit = async (values: Values) => {
        sent.push(values);
        if (sent.length === 1) await pending;
      };
      const message = "The moved video is invalid";
      const options: Pick<AppFormProps<Values>, "onValidate"> & { fields: typeof fields } = {
        fields: [...fields, { name: "namedRows", label: "Rows", type: "array", group: "meta" }],
        onValidate: ({ values }) => rejectLater && values.namedRows?.[1]?.video?.id === later.id
          ? { path: "namedRows.1.video", message }
          : undefined,
      };
      await render("save-covered-child-group", { ...initial, namedRows: [first, second] }, onSubmit, options);
      await act(() => methods.setValue("namedRows.0.video", null));
      await submit();
      await render("save-covered-child-group", { ...refreshed, namedRows: [second, first] }, onSubmit, options);
      const refreshedFirst = { ...first, video: { ...video, id: "Refreshed by parent" } };
      await render("save-covered-child-group", { ...refreshed, namedRows: [second, refreshedFirst] }, onSubmit, options);
      await act(() => methods.setValue("namedRows.1.video", later));
      await act(async () => { finishSave(); });
      const expected = [second, { ...first, video: later }];
      assert.deepEqual(methods.getValues("namedRows"), expected);
      await submit();
      assert.equal(sent.length, 1);
      assert.ok(container.textContent?.includes(message));
      rejectLater = false;
      await submit();
      assert.deepEqual(sent[1]?.namedRows, expected);
    });

    await t.test("a completed save preserves a newer local edit after consecutive refreshes and a reorder", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video: null, title: "Second row" };
      let finishSave!: () => void;
      const pending = new Promise<void>((resolve) => { finishSave = resolve; });
      const sent: Values[] = [];
      const onSubmit = async (values: Values) => {
        sent.push(values);
        if (sent.length === 1) await pending;
      };
      await render("save-consecutive-refreshes", { ...initial, items: [first, second] }, onSubmit);
      await clear();
      await submit();
      const updated = { ...first, video: { ...video, id: "Refreshed video" } };
      await render("save-consecutive-refreshes", { ...refreshed, items: [updated, second] }, onSubmit);
      await render("save-consecutive-refreshes", { ...refreshed, items: [second, updated] }, onSubmit);
      const later = { ...video, id: "Changed during save" };
      await act(() => methods.setValue("items.1.video", later));
      await act(async () => { finishSave(); });
      assert.deepEqual(methods.getValues("items"), [second, { ...updated, video: later }]);
      await submit();
      assert.deepEqual(sent[1]?.items, [second, { ...updated, video: later }]);
    });

    await t.test("a save acknowledgment follows a row across a sibling refresh and a later reorder", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video: null, title: "Second row" };
      let finishSave!: () => void;
      const pending = new Promise<void>((resolve) => { finishSave = resolve; });
      const onSubmit = () => pending;
      await render("save-acknowledgment-follows-row", { ...initial, items: [first, second] }, onSubmit);
      await clear();
      await submit();
      const updated = { ...first, title: "Refreshed row title" };
      await render("save-acknowledgment-follows-row", { ...refreshed, items: [updated, second] }, onSubmit);
      await render("save-acknowledgment-follows-row", { ...refreshed, items: [second, updated] }, onSubmit);
      await act(async () => { finishSave(); });
      const reset = container.querySelector<HTMLButtonElement>("button");
      assert.ok(reset);
      await act(() => reset.click());
      assert.deepEqual(methods.getValues("items"), [second, { ...updated, video: null }]);
    });

    for (const refreshKind of ["existing row", "separate insertion"]) {
      await t.test(`a confirmed local insertion survives a concurrent ${refreshKind} refresh`, async () => {
        const original: Item = { video, title: "First row" };
        const local: Item = { video: null, title: "Local row" };
        const parent: Item = { video, title: "Parent row" };
        let finishSave!: () => void;
        const pending = new Promise<void>((resolve) => { finishSave = resolve; });
        const onSubmit = () => pending;
        const key = `save-insert-${refreshKind}`;
        await render(key, { ...initial, items: [original] }, onSubmit);
        await act(() => methods.setValue("items", [original, local]));
        await submit();
        const incoming = refreshKind === "existing row" ? [parent] : [original, parent];
        await render(key, { ...refreshed, items: incoming }, onSubmit);
        await act(async () => { finishSave(); });
        const reset = container.querySelector<HTMLButtonElement>("button");
        assert.ok(reset);
        await act(() => reset.click());
        assert.deepEqual(methods.getValues("items"), [...incoming, local]);
      });
    }

    await t.test("a saved insertion survives a refresh with a conflicting row order", async () => {
      const first: Item = { video, title: "First row" };
      const second: Item = { video, title: "Second row" };
      const third: Item = { video, title: "Third row" };
      const local: Item = { video: null, title: "Local insertion" };
      const parent: Item = { video, title: "Parent insertion" };
      let finishSave!: () => void;
      const pending = new Promise<void>((resolve) => { finishSave = resolve; });
      const onSubmit = () => pending;
      const key = "save-insert-with-conflicting-reorder";
      await render(key, { ...initial, items: [first, second, third] }, onSubmit);
      await act(() => methods.setValue("items", [second, local, first, third]));
      await submit();
      await render(key, { ...refreshed, items: [third, parent, second, first] }, onSubmit);
      await act(async () => { finishSave(); });
      const reset = container.querySelector<HTMLButtonElement>("button");
      assert.ok(reset);
      await act(() => reset.click());
      assert.deepEqual(methods.getValues("items"), [third, parent, second, local, first]);
    });

    await t.test("a late save cannot undo an explicit reset followed by a refresh", async () => {
      let finishSave!: () => void;
      let resetForm!: () => void;
      const pending = new Promise<void>((resolve) => { finishSave = resolve; });
      const onSubmit = () => pending;
      const options: Pick<AppFormProps<Values>, "actions"> = {
        actions: [{ key: "capture", label: "Capture reset", type: "button", onClick: ({ reset }) => { resetForm = reset; } }],
      };
      await render("reset-during-pending-save", initial, onSubmit, options);
      const button = container.querySelector<HTMLButtonElement>("button");
      assert.ok(button);
      await act(() => button.click());
      await clear();
      await submit();
      await act(() => resetForm());
      await render("reset-during-pending-save", refreshed, onSubmit, options);
      await act(async () => { finishSave(); });
      await act(() => button.click());
      await act(() => resetForm());
      assert.deepEqual(methods.getValues(), refreshed);
    });

    await t.test("reordering default object keys during a save does not make its edits pending again", async () => {
      let finishSave!: () => void;
      const pending = new Promise<void>((resolve) => { finishSave = resolve; });
      const sent: Values[] = [];
      const onSubmit = async (values: Values) => {
        sent.push(values);
        if (sent.length === 1) await pending;
      };
      await render("save-equivalent-defaults", initial, onSubmit);
      await clear();
      await submit();
      assert.deepEqual(sent[0]?.items, [{ video: null }]);
      await render("save-equivalent-defaults", { title: initial.title, items: initial.items }, onSubmit);
      await act(async () => { finishSave(); });
      const incoming = { ...refreshed, items: [{ video: { ...video, id: "Updated by parent" } }] };
      await render("save-equivalent-defaults", incoming, onSubmit);
      assert.deepEqual(methods.getValues(), incoming);
      await submit();
      assert.deepEqual(sent[1], incoming);
    });

    await t.test("refreshing defaults can remove a nested property explicitly set to undefined", async () => {
      await render("default-property-presence", { ...initial, metadata: { video, id: undefined } });
      assert.ok(Object.hasOwn(methods.getValues("metadata")!, "id"));
      const incoming = { ...initial, metadata: { video } };
      await render("default-property-presence", incoming);
      assert.deepEqual(methods.getValues(), incoming);
    });

    await t.test("refreshing defaults distinguishes a null row from an undefined row", async () => {
      await render("default-row-nullish", { ...initial, namedRows: [null] });
      const incoming = { ...initial, namedRows: [undefined] };
      await render("default-row-nullish", incoming);
      assert.deepEqual(methods.getValues("namedRows"), [undefined]);
    });
  } finally {
    await act(async () => { root.unmount(); });
    await server.close();
    dom.window.close();
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
