import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement, useEffect } from "react";
import { createServer, type Plugin, type ViteDevServer } from "vite";
import type { Root } from "react-dom/client";
import type { Point } from "../src/features/cms/contract/point.ts";

const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));

type PointDom = { window: JSDOM["window"]; server: ViteDevServer; root: Root };

async function withPointDom(run: (context: PointDom) => Promise<void>, plugins: Plugin[] = []) {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  const { window } = dom;
  const globals = {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    Element: window.Element,
    Node: window.Node,
    getComputedStyle: window.getComputedStyle.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previousGlobals = Object.fromEntries(Object.keys(globals).map((key) => [key, Reflect.get(globalThis, key)]));
  Object.assign(globalThis, globals);
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
    resolve: { alias: { "@admin": adminRoot } },
    esbuild: { jsx: "automatic" },
    plugins,
  });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(window.document.getElementById("root")!);

  try {
    await run({ window, server, root });
  } finally {
    await act(async () => { root.unmount(); });
    await server.close();
    window.close();
    Object.assign(globalThis, previousGlobals);
  }
}

test("coordinate inputs round edits and discard a pending clear when the point changes", async () => {
  await withPointDom(async ({ window, server, root }) => {
    const { PointCoordinates } = await server.ssrLoadModule("/features/cms/form/point-coordinates.tsx") as typeof import("../src/features/cms/form/point-coordinates");
    const saved: Array<Point | null> = [];
    const render = (point: Point | undefined, clearable: boolean, disabled = false) => createElement(PointCoordinates, {
      point,
      disabled,
      onChange: (next) => {
        saved.push(next);
        root.render(render(next, clearable));
      },
      onClear: clearable ? () => { saved.push(null); } : undefined,
    });
    await act(async () => { root.render(render({ x: 25, y: 50 }, true)); });
    const x = window.document.querySelector('input[aria-label="X"]') as HTMLInputElement;
    const setInput = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    assert.ok(x && setInput);
    const input = async (value: string) => act(async () => {
      setInput.call(x, value);
      x.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
    });
    const blur = async () => act(async () => {
      x.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
    });

    assert.equal(x.value, "25.00");
    assert.equal(x.parentElement?.querySelector('[data-slot="input-group-addon"]')?.textContent, "X");
    await input("10.075");
    assert.deepEqual(saved, [{ x: 10.08, y: 50 }]);
    assert.equal(x.value, "10.075");
    await blur();
    assert.equal(x.value, "10.08");

    await input("");
    await act(async () => { root.render(render({ x: 10.08, y: 75 }, true)); });
    const refreshedX = x.value;
    await blur();
    assert.deepEqual(saved, [{ x: 10.08, y: 50 }]);
    assert.equal(refreshedX, "10.08");

    await input("");
    await blur();
    assert.equal(saved.at(-1), null);

    await act(async () => { root.render(render({ x: 10.08, y: 50 }, false)); });
    await input("");
    await blur();
    assert.equal(saved.length, 2);
    assert.equal(x.value, "10.08");

    await act(async () => { root.render(render({ x: 10.08, y: 50 }, true)); });
    await input("");
    await act(async () => { root.render(render({ x: 10.08, y: 50 }, true, true)); });
    assert.equal(x.value, "10.08");
    await act(async () => { root.render(render({ x: 10.08, y: 50 }, true)); });
    await blur();
    assert.equal(saved.length, 2);
  });
});

test("submitting with Enter clears an optional point unless the form has refreshed it", async () => {
  await withPointDom(async ({ window, server, root }) => {
    const [{ CmsPointControl }, { FormProvider, useForm }] = await Promise.all([
      server.ssrLoadModule("/features/cms/form/point-control.tsx"),
      server.ssrLoadModule("react-hook-form"),
    ]);
    const submitted: Array<Point | null> = [];
    let refresh: (point: Point) => void;
    function Harness() {
      const form = useForm({ defaultValues: { position: { x: 25, y: 50 } } });
      refresh = (position) => form.reset({ position });
      return createElement(FormProvider, form,
        createElement("form", {
          onSubmit: (event: { preventDefault: () => void }) => {
            event.preventDefault();
            submitted.push(form.getValues("position"));
          },
        }, createElement(CmsPointControl, {
          fieldSchema: { name: "position", label: "Position", props: { area: "1:1" } },
        })),
      );
    }
    await act(async () => { root.render(createElement(Harness)); });
    const x = window.document.querySelector<HTMLInputElement>('input[aria-label="X"]');
    const setInput = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    assert.ok(x?.form && setInput);
    const form = x.form;
    await act(async () => {
      x.focus();
      setInput.call(x, "");
      x.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
    });
    await act(async () => {
      const enter = new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      assert.equal(x.dispatchEvent(enter), true);
      form.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    });
    assert.equal(window.document.activeElement, x);
    assert.deepEqual(submitted, [null]);

    await act(async () => { refresh({ x: 30, y: 40 }); });
    await act(async () => {
      setInput.call(x, "");
      x.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
    });
    const latest = { x: 65, y: 75 };
    await act(async () => {
      refresh(latest);
      x.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      form.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    });
    assert.deepEqual(submitted, [null, latest]);
  });
});


async function mountPointList({ window, server, root }: PointDom) {
  const [
    { CmsPointsControl },
    { builtinCmsFormTypes, toCmsFormFields },
    { FormProvider, useForm },
    { TooltipProvider },
    { subscribeToFormChanges },
  ] = await Promise.all([
    server.ssrLoadModule("/features/cms/form/points-control.tsx"),
    server.ssrLoadModule("/features/cms/form/setting-fields.ts"),
    server.ssrLoadModule("react-hook-form"),
    server.ssrLoadModule("/common/ui/tooltip.tsx"),
    server.ssrLoadModule("/common/form/form-value-subscription.ts"),
  ]);
  const [fieldSchema] = toCmsFormFields([{
    type: "points",
    id: "positions",
    label: "Positions",
    default: [],
    area: "12:7",
    required: true,
    minItems: 2,
    maxItems: 3,
  }], builtinCmsFormTypes);
  const changes: Array<string | undefined> = [];
  let read: (() => { positions: Point[] }) | undefined;
  let refresh: (positions: Point[]) => void;
  function Harness() {
    const form = useForm({ defaultValues: { positions: [{ x: 0, y: 0 }, { x: 100, y: 100 }] } });
    read = form.getValues;
    refresh = (positions) => form.reset({ positions });
    useEffect(() => subscribeToFormChanges(form, (_values: unknown, info: { name?: string }) => {
      changes.push(info.name);
    }), [form]);
    return createElement(TooltipProvider, null,
      createElement(FormProvider, form, createElement(CmsPointsControl, { fieldSchema })),
    );
  }
  await act(async () => { root.render(createElement(Harness)); });
  assert.ok(read);
  const button = (name: string) => {
    const element = window.document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
    assert.ok(element);
    return element;
  };
  return { read, button, changes, refresh: (positions: Point[]) => refresh(positions) };
}

test("point list controls enforce addition and removal limits", async () => {
  await withPointDom(async (context) => {
    const { read, button } = await mountPointList(context);
    const add = button("Add point");
    const remove = () => button("Remove point");

    assert.equal(remove().disabled, true);
    assert.equal(add.disabled, false);
    await act(async () => { add.click(); });
    assert.equal(read().positions.length, 3);
    assert.equal(add.disabled, true);
    assert.equal(remove().disabled, false);
    await act(async () => { remove().click(); });
    assert.equal(read().positions.length, 2);
    assert.equal(remove().disabled, true);
  });
});

test("point list additions and removals respect a refresh before React redraws", async (t) => {
  await withPointDom(async (context) => {
    const { read, button, refresh } = await mountPointList(context);
    const two = [{ x: 11, y: 22 }, { x: 33, y: 44 }];
    const three = [...two, { x: 55, y: 66 }];

    await t.test("add checks the latest limit and preserves refreshed points", async () => {
      await act(async () => {
        refresh(three);
        button("Add point").click();
      });
      assert.deepEqual(read().positions, three);

      await act(async () => { refresh(two); });
      const updated = [{ x: 9, y: 8 }, { x: 7, y: 6 }];
      await act(async () => {
        refresh(updated);
        button("Add point").click();
      });
      assert.equal(read().positions.length, 3);
      assert.deepEqual(read().positions.slice(0, 2), updated);
    });

    await t.test("remove does not delete against a refreshed list", async () => {
      await act(async () => { refresh(three); });
      await act(async () => {
        refresh(two);
        button("Remove point").click();
      });
      assert.deepEqual(read().positions, two);
    });
  });
});

test("an inline coordinate edit cannot overwrite a point refreshed before React redraws", async () => {
  await withPointDom(async (context) => {
    const { window } = context;
    const { read, refresh } = await mountPointList(context);
    const x = window.document.querySelector<HTMLInputElement>('input[aria-label="X"]');
    const setInput = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    assert.ok(x && setInput);
    const updated = [{ x: 12, y: 34 }, { x: 56, y: 78 }];
    await act(async () => {
      refresh(updated);
      setInput.call(x, "25");
      x.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
    });
    assert.deepEqual(read().positions, updated);
    assert.equal(x.value, "12.00");
  });
});

test("point list sorting keeps refreshed coordinates when the list changes before drop", async () => {
  await withPointDom(async (context) => {
    const { window } = context;
    const { read, refresh } = await mountPointList(context);
    const clickAction = (name: string) => {
      const action = window.document.querySelector<HTMLButtonElement>(`[data-test-sort="${name}"]`);
      assert.ok(action);
      action.click();
    };
    const click = async (name: string) => act(async () => { clickAction(name); });
    await click("start");
    await act(async () => { refresh(read().positions.map((point) => ({ ...point }))); });
    await click("drop");
    assert.deepEqual(read().positions, [{ x: 100, y: 100 }, { x: 0, y: 0 }]);

    await click("start");
    const updated = [{ x: 12, y: 34 }, { x: 56, y: 78 }];
    await act(async () => { refresh(updated); });
    await click("drop");
    assert.deepEqual(read().positions, updated);

    await click("start");
    await click("drop");
    assert.deepEqual(read().positions, [updated[1], updated[0]]);

    await click("start");
    const immediate = [{ x: 11, y: 22 }, { x: 33, y: 44 }];
    await act(async () => {
      refresh(immediate);
      clickAction("drop");
    });
    assert.deepEqual(read().positions, immediate);
  }, [{
    name: "test-point-sort",
    enforce: "pre",
    transform(source, id) {
      if (!id.endsWith("/features/cms/form/points-list.tsx")) return;
      return source.replace('from "@dnd-kit/core"', 'from "virtual:test-point-sort"');
    },
    resolveId(id) {
      if (id === "virtual:test-point-sort") return "\0test-point-sort";
    },
    load(id) {
      if (id !== "\0test-point-sort") return;
      return `
        import { createElement } from "react";
        export { KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
        export function DndContext({ children, onDragStart, onDragEnd }) {
          const [first, last] = children.props.items;
          const active = { id: first };
          return createElement("div", null,
            children,
            createElement("button", { key: "start", "data-test-sort": "start", onClick: () => onDragStart?.({ active }) }),
            createElement("button", { key: "drop", "data-test-sort": "drop", onClick: () => onDragEnd({ active, over: { id: last } }) }),
          );
        }
      `;
    },
  }]);
});

test("point dragging throttles only the marker and commits one leaf on release", async ({ mock }) => {
  await withPointDom(async (context) => {
    const { window } = context;
    const { read, button, changes } = await mountPointList(context);
    const marker = button("Point 1");
    const area = marker.parentElement!;
    let boundsReads = 0;
    area.getBoundingClientRect = () => {
      boundsReads++;
      return new window.DOMRect(0, 0, 200, 100);
    };
    marker.setPointerCapture = () => {};
    const sibling = read().positions[1];

    let now = 0;
    let timerId = 0;
    const pending = new Map<number, { callback: () => void; delay: number }>();
    mock.method(performance, "now", () => now);
    mock.method(window, "setTimeout", (callback: () => void, delay: number) => {
      pending.set(++timerId, { callback, delay });
      return timerId;
    });
    mock.method(window, "clearTimeout", (id: number) => { pending.delete(id); });
    const pointer = (type: string, clientX: number, clientY: number) => act(async () => {
      marker.dispatchEvent(new window.PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, clientX, clientY }));
    });

    await pointer("pointerdown", 0, 0);
    await pointer("pointermove", 20, 0);
    assert.equal(marker.style.transform, "translate3d(20px, 0px, 0)");
    now = 15;
    await pointer("pointermove", 40, 10);
    assert.equal(marker.style.transform, "translate3d(20px, 0px, 0)");
    assert.equal(pending.get(1)?.delay, 45);
    now = 40;
    await pointer("pointermove", 50, 12);
    assert.equal(pending.size, 1);
    assert.equal(boundsReads, 2);
    assert.deepEqual(changes, []);
    assert.deepEqual(read().positions[0], { x: 0, y: 0 });

    now = 60;
    const scheduled = pending.get(1)!;
    pending.delete(1);
    scheduled.callback();
    assert.equal(marker.style.transform, "translate3d(50px, 12px, 0)");
    now = 80;
    await pointer("pointermove", 60, 15);
    assert.equal(pending.get(2)?.delay, 40);
    await pointer("pointerup", 70, 25);
    assert.equal(pending.size, 0);
    assert.equal(boundsReads, 4);
    assert.equal(marker.style.transform, "");
    assert.deepEqual(changes, ["positions.0"]);
    assert.deepEqual(read().positions[0], { x: 35, y: 25 });
    assert.equal(read().positions[1], sibling);

    await pointer("pointerdown", 70, 25);
    await pointer("pointermove", 72, 25);
    await pointer("pointerup", 72, 25);
    assert.deepEqual(changes, ["positions.0"]);

    await pointer("pointerdown", 70, 25);
    await pointer("pointermove", 85, 25);
    await pointer("pointerup", 72, 25);
    assert.deepEqual(read().positions[0], { x: 36, y: 25 });
    assert.deepEqual(changes, ["positions.0", "positions.0"]);
  });
});

test("point dragging uses the current area and survives an equivalent form refresh", async () => {
  await withPointDom(async (context) => {
    const { window } = context;
    const { read, button, refresh } = await mountPointList(context);
    const marker = button("Point 2");
    const area = marker.parentElement!;
    let rect = new window.DOMRect(30, 40, 200, 100);
    area.getBoundingClientRect = () => rect;
    marker.setPointerCapture = () => {};
    const pointer = (type: string, clientX: number, clientY: number) => act(async () => {
      marker.dispatchEvent(new window.PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, clientX, clientY }));
    });

    await pointer("pointerdown", 225, 135);
    rect = new window.DOMRect(50, 20, 100, 200);
    await pointer("pointermove", 95, 105);
    assert.equal(marker.style.transform, "translate3d(-50px, -110px, 0)");
    assert.deepEqual(read().positions[1], { x: 100, y: 100 });

    const beforeRefresh = read().positions;
    await act(async () => { refresh(beforeRefresh.map((point) => ({ ...point }))); });
    assert.notEqual(read().positions, beforeRefresh);
    assert.equal(marker.style.transform, "translate3d(-50px, -110px, 0)");

    rect = new window.DOMRect(60, 10, 100, 200);
    await pointer("pointerup", 95, 105);
    assert.deepEqual(read().positions[1], { x: 40, y: 50 });
    assert.equal(marker.style.transform, "");

    await pointer("pointerdown", 100, 110);
    await pointer("pointermove", 120, 115);
    assert.notEqual(marker.style.transform, "");
    const replaced = [{ x: 0, y: 0 }, { x: 60, y: 75 }];
    await act(async () => { refresh(replaced); });
    assert.equal(marker.style.transform, "");
    await pointer("pointerup", 130, 120);
    assert.deepEqual(read().positions, replaced);

    await pointer("pointerdown", 120, 160);
    await pointer("pointermove", 130, 170);
    const nextRefresh = [{ x: 0, y: 0 }, { x: 70, y: 80 }];
    await act(async () => {
      refresh(nextRefresh);
      marker.dispatchEvent(new window.PointerEvent("pointerup", {
        bubbles: true, pointerId: 1, button: 0, clientX: 145, clientY: 175,
      }));
    });
    assert.deepEqual(read().positions, nextRefresh);
  });
});
