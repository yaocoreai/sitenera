import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createElement, useEffect, useMemo, type ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createFormControl, FormProvider, useForm, useFormContext, type UseFormReturn } from "react-hook-form";
import { createServer } from "vite";
import { matchVisibilityCondition, visibilityFieldChanged, visibilityWatchFields } from "../src/common/form/form-control-utils.ts";
import { readFormFieldValue } from "../src/common/form/form-path.ts";
import { subscribeToFormChanges, useStoredFieldValue, useTrackedFormValues } from "../src/common/form/form-value-subscription.ts";

type Values = { title: string; note: string; body: { content: string[] } };

test("reading a field path does not visit unrelated form values", () => {
  const form = createFormControl<Values>({ defaultValues: { title: "Original", note: "", body: { content: ["Text"] } } });
  let reads = 0;
  Object.defineProperty(form.control._defaultValues, "note", {
    enumerable: true,
    get: () => { reads++; return ""; },
  });
  assert.equal(readFormFieldValue(form.control, 'body["content"][0]' as "body.content.0"), "Text");
  assert.equal(reads, 0);
  const unsubscribe = form.subscribe({ formState: {}, callback: () => {} });
  try {
    form.setValue("title", "Edited");
    assert.equal(readFormFieldValue(form.control, "title"), "Edited");
  } finally {
    unsubscribe();
  }
});

test("a field change does not copy the rest of the form", async () => {
  const dom = new JSDOM("<!DOCTYPE html><html><body><div id=\"root\"></div></body></html>", { url: "http://localhost" });
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousHtml = globalThis.HTMLElement;
  const previousNode = globalThis.Node;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Node = dom.window.Node;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const body = { content: ["Hello"] };
  const seen: { name?: string; body: Values["body"] }[] = [];
  let methods: UseFormReturn<Values> | undefined;
  function Harness() {
    const form = useForm<Values>({ defaultValues: { title: "Old", note: "", body } });
    methods = form;
    useEffect(() => subscribeToFormChanges(form, (values, info) => {
      seen.push({ name: info.name, body: values.body });
    }), [form]);
    return null;
  }
  const root = createRoot(document.getElementById("root")!);
  try {
    await act(async () => { root.render(createElement(Harness) as ReactNode); });
    const form = methods;
    if (!form) throw new Error("Form did not mount");
    const liveBody = form.getValues().body;
    const title = form.register("title");
    await act(async () => {
      await title.onChange({ target: { name: "title", value: "New" }, type: "change" });
    });
    await act(async () => {
      await title.onChange({ target: { name: "title", value: "Newer" }, type: "change" });
    });
    await act(async () => { form.setValue("note", "Remembered"); });
    await act(async () => { form.reset({ title: "Reset", note: "", body: liveBody }); });
    assert.deepEqual(seen.map((item) => item.name), ["title", "title", "note", undefined]);
    assert.equal(seen[0]?.body, liveBody);
    assert.equal(seen[1]?.body, liveBody);
    assert.equal(seen[2]?.body, liveBody);
    assert.equal(form.getValues().title, "Reset");
    assert.equal(form.getValues().note, "");
  } finally {
    await act(async () => { root.unmount(); });
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.HTMLElement = previousHtml;
    globalThis.Node = previousNode;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test("visibility follows only the fields it names", () => {
  const show = { all: [{ field: "showArrow", operator: "equals" as const, value: true }] };
  assert.deepEqual(visibilityWatchFields([undefined, show]), ["showArrow"]);
  assert.deepEqual(visibilityWatchFields([undefined]), []);
  assert.equal(visibilityWatchFields([() => true]), undefined);
  assert.equal(visibilityFieldChanged("title", ["showArrow"]), false);
  assert.equal(visibilityFieldChanged("showArrow", ["showArrow"]), true);
  assert.equal(visibilityFieldChanged("style.showArrow", ["style"]), true);
  assert.equal(visibilityFieldChanged(undefined, ["showArrow"]), true);
  assert.equal(visibilityFieldChanged("title", undefined), true);
  const indexed = { field: "items[0].enabled" as "items.0.enabled", value: true };
  assert.equal(matchVisibilityCondition({ items: [{ enabled: true }] }, indexed), true);
  assert.deepEqual(visibilityWatchFields([indexed]), ["items.0.enabled"]);
});

test("form notifications identify bracket and dot paths as the same nested field", () => {
  const form = createFormControl<{ applications: { video: string | null }[] }>({
    defaultValues: { applications: [{ video: null }] },
  });
  const changes: unknown[] = [];
  const stopTracking = subscribeToFormChanges(form, (values, { name }) => {
    changes.push({ name, video: values.applications[0]?.video });
  });
  const stopWatching = form.subscribe({ formState: { values: true }, callback: () => {} });
  try {
    form.setValue('applications[0]["video"]' as "applications.0.video", "selected");
    form.setValue("applications.0.video", null);
    assert.deepEqual(changes, [
      { name: "applications.0.video", video: "selected" },
      { name: "applications.0.video", video: null },
    ]);
  } finally {
    stopTracking();
    stopWatching();
  }
});

test("watched link changes reach the parent form when selected or cleared", () => {
  type Link = { reference: string; id: string; target: string };
  const form = createFormControl<{ href: Link | null }>({ defaultValues: { href: null } });
  const stopWatching = form.subscribe({ name: "href", formState: { values: true }, callback: () => {} });
  const seen: (Link | null)[] = [];
  const stopTracking = subscribeToFormChanges(form, (values, { name }) => {
    if (name === "href") seen.push(values.href);
  });
  const link = { reference: "asset.link", id: "category", target: "_self" };
  try {
    form.setValue("href", link, { shouldDirty: true, shouldTouch: true });
    form.setValue("href", link, { shouldDirty: true, shouldTouch: true });
    form.setValue("href", null, { shouldDirty: true, shouldTouch: true });
    assert.deepEqual(seen, [link, null]);
  } finally {
    stopTracking();
    stopWatching();
  }
});

test("clearing a nested asset reference and then reordering notifies the parent form", async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>');
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  type Application = { title: string; video: { reference: "asset.video"; id: string } | null };
  type FormValues = { applications: Application[] };
  const path = "applications.0.video";
  const first: Application = { title: "Packaging", video: { reference: "asset.video", id: "packaging-video" } };
  const second: Application = { title: "Shipping", video: { reference: "asset.video", id: "shipping-video" } };
  const third: Application = { title: "Storage", video: null };
  const changes: unknown[] = [];
  let methods: UseFormReturn<FormValues> | undefined;
  let clearVideo: (() => void) | undefined;
  let reorder: (() => void) | undefined;

  function Harness() {
    const form = useForm<FormValues>({ defaultValues: { applications: [first, second, third] } });
    const [, commit] = useStoredFieldValue(form, "applications");
    methods = form;
    clearVideo = () => {
      const [, ...siblings] = form.getValues("applications");
      commit([{ ...first, video: null }, ...siblings], { path: "0.video", value: null, refresh: false });
    };
    reorder = () => {
      const [cleared, shipping, storage] = form.getValues("applications");
      commit([shipping, storage, cleared]);
    };
    useEffect(() => subscribeToFormChanges(form, (values, info) => {
      changes.push({ name: info.name, videos: values.applications.map((item) => item.video) });
    }), [form]);
    return null;
  }

  const root = createRoot(document.getElementById("root")!);
  try {
    await act(async () => { root.render(createElement(Harness)); });
    assert.ok(methods);
    assert.ok(clearVideo);
    assert.ok(reorder);
    const sibling = methods.getValues("applications.1");
    await act(clearVideo);
    assert.deepEqual(changes, [{ name: path, videos: [null, second.video, null] }]);
    assert.equal(methods.getFieldState(path).isDirty, true);
    assert.equal(methods.getValues("applications.1"), sibling);
    await act(reorder);
    assert.deepEqual(changes.slice(1), [{ name: "applications", videos: [second.video, null, null] }]);
    assert.deepEqual(methods.getValues("applications"), [second, third, { ...first, video: null }]);
  } finally {
    await act(async () => { root.unmount(); });
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    dom.window.close();
  }
});

test("a stored object refreshes when another control edits a child or clears the object", async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>');
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  type FormValues = { item?: { title: string } };
  let methods: UseFormReturn<FormValues> | undefined;
  function Harness() {
    const form = useForm<FormValues>({ defaultValues: { item: { title: "Original" } } });
    const [item] = useStoredFieldValue(form, "item");
    const title = useMemo(() => (item as FormValues["item"])?.title ?? "Empty", [item]);
    methods = form;
    return createElement("output", null, title);
  }

  const container = document.getElementById("root")!;
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(Harness)); });
    assert.ok(methods);
    const form = methods;
    assert.equal(container.textContent, "Original");
    await act(async () => { form.setValue("item", undefined); });
    assert.equal(container.textContent, "Empty");
    await act(async () => { form.reset(); });
    assert.equal(container.textContent, "Original");
    await act(async () => { form.setValue("item.title", "Updated"); });
    assert.equal(container.textContent, "Updated");
    await act(async () => { form.setValue("item", undefined); });
    assert.equal(container.textContent, "Empty");
  } finally {
    await act(async () => { root.unmount(); });
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    dom.window.close();
  }
});

test("a nested write does not hide synchronous updates from the parent subscriber", async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>');
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  type Values = { item: { title: string; video: string | null } };
  const initial: Values["item"] = { title: "Opening title", video: "opening-video" };
  let clearVideo!: () => void;
  function Harness() {
    const methods = useForm<Values>({ defaultValues: { item: initial } });
    const [value, commit] = useStoredFieldValue(methods, "item");
    clearVideo = () => commit({ ...initial, video: null }, { path: "video", value: null });
    useEffect(() => subscribeToFormChanges(methods, (values, info) => {
      if (info.name === "item.video" && values.item.video === null) {
        methods.setValue("item.title", "Refreshed title");
        methods.setValue("item.video", "replacement-video");
      }
    }), [methods]);
    const item = value as Values["item"];
    return createElement("output", null, `${item.title} | ${item.video ?? "cleared"}`);
  }

  const container = document.getElementById("root")!;
  const root = createRoot(container);
  try {
    await act(() => root.render(createElement(Harness)));
    await act(() => clearVideo());
    assert.equal(container.textContent, "Refreshed title | replacement-video");
  } finally {
    await act(() => root.unmount());
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    dom.window.close();
  }
});

test("form validation does not echo a quiet editor write back to the editor", async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>');
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  type Values = { content: { level: number } };
  let form!: UseFormReturn<Values>;
  let changeHeading!: (level: number) => void;
  function EditorField() {
    const methods = useFormContext<Values>();
    const [value, commit] = useStoredFieldValue(methods, "content");
    changeHeading = (level) => commit({ level }, { refresh: false });
    return createElement("output", null, (value as Values["content"]).level);
  }
  function Harness() {
    form = useForm<Values>({ defaultValues: { content: { level: 1 } } });
    const invalid = Boolean(form.formState.errors.content);
    return createElement(FormProvider<Values>, {
      ...form,
      children: createElement("div", { "data-invalid": invalid }, createElement(EditorField)),
    });
  }

  const container = document.getElementById("root")!;
  const root = createRoot(container);
  try {
    await act(() => root.render(createElement(Harness)));
    await act(() => changeHeading(3));
    assert.equal(form.getValues("content").level, 3);
    assert.equal(container.textContent, "1");

    await act(() => form.setError("content", { type: "validate" }));
    assert.equal(container.firstElementChild?.getAttribute("data-invalid"), "true");
    assert.equal(container.textContent, "1");

    await act(() => form.setValue("content", { level: 6 }));
    assert.equal(container.textContent, "6");
    await act(() => form.reset());
    assert.equal(container.textContent, "1");
  } finally {
    await act(() => root.unmount());
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    dom.window.close();
  }
});

test("the nested editor publishes clears after reordering and publishes a reset to its initial draft", async () => {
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
  const dom = new JSDOM('<!doctype html><div id="root"></div>');
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const first = { video: { reference: "asset.video", id: "first" } };
  const second = { video: { reference: "asset.video", id: "second" } };
  type FormValues = { id: string; applications: { video: typeof first.video | null }[] };
  const initial: FormValues = { id: "section", applications: [first, second] };
  const changes: { name?: string; value: FormValues }[] = [];
  let methods: UseFormReturn<FormValues> | undefined;
  function CaptureForm() {
    methods = useFormContext<FormValues>();
    return null;
  }

  const root = createRoot(document.getElementById("root")!);
  try {
    const { ObjectFieldsEditor } = await server.ssrLoadModule("/common/form/object/object-fields-editor.tsx");
    await act(async () => {
      root.render(createElement(ObjectFieldsEditor, {
        value: initial,
        fields: [{ type: "input", name: "applications", label: "Applications" }],
        controls: { input: CaptureForm },
        onChange: (value: FormValues, name?: string) => changes.push({ name, value: structuredClone(value) }),
      }));
    });
    assert.ok(methods);
    const form = methods;
    const clear = () => form.setValue("applications.0.video", null);
    await act(() => form.setValue("applications[0].video" as "applications.0.video", null));
    await act(() => form.setValue("applications", [second, { video: null }]));
    await act(clear);
    await act(() => form.reset());
    await act(() => form.reset());
    assert.deepEqual(changes, [
      { name: "applications.0.video", value: { ...initial, applications: [{ video: null }, second] } },
      { name: "applications", value: { ...initial, applications: [second, { video: null }] } },
      { name: "applications.0.video", value: { ...initial, applications: [{ video: null }, { video: null }] } },
      { name: undefined, value: initial },
    ]);
  } finally {
    await act(async () => { root.unmount(); });
    await server.close();
    dom.window.close();
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test("tracked form values skip unrelated fields and keep the nested object", async () => {
  const dom = new JSDOM("<!DOCTYPE html><html><body><div id=\"root\"></div></body></html>", { url: "http://localhost" });
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousHtml = globalThis.HTMLElement;
  const previousNode = globalThis.Node;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Node = dom.window.Node;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const body = { content: ["Hello"] };
  const seen: Values["body"][] = [];
  let methods: UseFormReturn<Values> | undefined;
  function Harness() {
    const form = useForm<Values>({ defaultValues: { title: "Old", note: "", body } });
    methods = form;
    const values = useTrackedFormValues(form, true, (name) => name === "note" || name === undefined);
    seen.push(values.body);
    return null;
  }
  const root = createRoot(document.getElementById("root")!);
  try {
    await act(async () => { root.render(createElement(Harness) as ReactNode); });
    const form = methods;
    if (!form) throw new Error("Form did not mount");
    const liveBody = form.getValues().body;
    const title = form.register("title");
    const mounted = seen.length;
    await act(async () => {
      await title.onChange({ target: { name: "title", value: "New" }, type: "change" });
    });
    assert.equal(seen.length, mounted);
    await act(async () => { form.setValue("note", "Remembered"); });
    assert.equal(seen.length, mounted + 1);
    assert.equal(seen.at(-1), liveBody);
  } finally {
    await act(async () => { root.unmount(); });
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.HTMLElement = previousHtml;
    globalThis.Node = previousNode;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test("a registered text field does not copy the rest of the form", async () => {
  const dom = new JSDOM("<!DOCTYPE html><html><body><div id=\"root\"></div></body></html>", { url: "http://localhost" });
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousHtml = globalThis.HTMLElement;
  const previousNode = globalThis.Node;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Node = dom.window.Node;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const body = { content: ["Hello"] };
  const root = createRoot(document.getElementById("root")!);
  const copies: unknown[] = [];
  try {
    let methods: UseFormReturn<Values> | undefined;
    function Registered() {
      const form = useForm<Values>({ defaultValues: { title: "Old", note: "", body } });
      methods = form;
      return createElement("input", form.register("title"));
    }
    await act(async () => { root.render(createElement(Registered) as ReactNode); });
    const form = methods;
    if (!form) throw new Error("Form did not mount");
    const liveBody = form.getValues().body;
    const subject = (form.control as unknown as {
      _subjects: { state: { subscribe: (observer: { next: (payload: { values?: { body?: unknown } }) => void }) => { unsubscribe: () => void } } };
    })._subjects.state;
    const subscription = subject.subscribe({
      next: (payload) => {
        if (payload.values?.body) copies.push(payload.values.body);
      },
    });
    const title = form.register("title");
    const input = document.querySelector("input");
    if (!input) throw new Error("Input did not mount");
    input.value = "New";
    await act(async () => {
      await title.onChange({ target: input, type: "change" });
    });
    subscription.unsubscribe();
    assert.equal(form.getValues().title, "New");
    assert.equal(form.getValues().body, liveBody);
    assert.deepEqual(copies, []);
  } finally {
    await act(async () => { root.unmount(); });
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.HTMLElement = previousHtml;
    globalThis.Node = previousNode;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
