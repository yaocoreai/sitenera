import assert from "node:assert/strict";
import test from "node:test";
import { getThemeEnvironment, subscribeThemeEnvironment, type ThemeEnvironment } from "@platform/theme/environment.client.ts";
import { themePreviewAttributes, themePreviewEnvironmentAttributes, themePreviewEnvironmentId } from "@platform/theme/surface.ts";

test("publishes the viewport category only for confirmed editor previews", () => {
  for (const query of ["type=template", "type=section", "type=theme", "content=slots"]) {
    const url = new URL(`https://example.test/_preview_?${query}&viewportCategory=tablet`);
    assert.equal(themePreviewAttributes(url, { preview: true })["data-cms-viewport-category"], "tablet");
    assert.equal(themePreviewAttributes(url, {})["data-cms-viewport-category"], undefined);
  }
  const invalid = new URL("https://example.test/_preview_?viewportCategory=unknown");
  assert.equal(themePreviewAttributes(invalid, { preview: true })["data-cms-viewport-category"], undefined);
  const standalone = new URL("https://example.test/products?viewportCategory=tablet");
  assert.equal(themePreviewAttributes(standalone, { preview: true })["data-cms-viewport-category"], undefined);
});

test("reads simulated viewports after parsing and subscribes to actual viewport crossings", (t) => {
  const dataset: Record<string, string> = {};
  let platformMarker: { dataset: Record<string, string> } | null = null;
  const tablet = Object.assign(new EventTarget(), { matches: false });
  const desktop = Object.assign(new EventTarget(), { matches: false });
  const matchMedia = (query: string) => query === "(min-width: 48rem)" ? tablet : desktop;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const document = Object.assign(new EventTarget(), {
    readyState: "loading",
    documentElement: { dataset },
    getElementById: () => ({ tagName: "DIV", dataset: {} }),
    querySelector: (selector: string) => selector === `script#${themePreviewEnvironmentId}[type="application/json"][data-cms-preview="1"]`
      ? platformMarker
      : null,
  });
  Object.defineProperty(globalThis, "document", { configurable: true, value: document });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { matchMedia } });
  t.after(() => {
    for (const [key, descriptor] of [["document", previousDocument], ["window", previousWindow]] as const) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  assert.deepEqual(getThemeEnvironment(), {
    preview: { isPreview: false, surface: "live" },
    viewport: { category: "mobile" },
  });
  const earlyChanges: ThemeEnvironment[] = [];
  const stopEarly = subscribeThemeEnvironment((value) => earlyChanges.push(value));
  const stopBeforeReady = subscribeThemeEnvironment(() => assert.fail("unsubscribed before parsing finished"));
  stopBeforeReady();
  const url = new URL("https://example.test/_preview_?type=theme&viewportCategory=desktop");
  const marker = themePreviewEnvironmentAttributes(url, { preview: true });
  platformMarker = { dataset: {
    cmsPreview: marker["data-cms-preview"]!,
    cmsPreviewSurface: marker["data-cms-preview-surface"]!,
    cmsViewportCategory: marker["data-cms-viewport-category"]!,
  } };
  document.readyState = "interactive";
  document.dispatchEvent(new Event("DOMContentLoaded"));
  assert.deepEqual(earlyChanges, [{
    preview: { isPreview: true, surface: "theme" },
    viewport: { category: "desktop" },
  }]);
  tablet.matches = true;
  tablet.dispatchEvent(new Event("change"));
  assert.equal(earlyChanges.length, 1);
  stopEarly();

  const changes: ThemeEnvironment[] = [];
  const unsubscribeSimulated = subscribeThemeEnvironment((value) => changes.push(value));
  assert.deepEqual(getThemeEnvironment(), {
    preview: { isPreview: true, surface: "theme" },
    viewport: { category: "desktop" },
  });
  tablet.matches = true;
  tablet.dispatchEvent(new Event("change"));
  assert.deepEqual(changes, []);
  unsubscribeSimulated();

  platformMarker = null;
  Object.assign(dataset, { cmsPreview: "1", cmsPreviewSurface: "ticket", cmsViewportCategory: "desktop" });
  assert.equal(getThemeEnvironment().viewport.category, "tablet");
  const unsubscribe = subscribeThemeEnvironment((value) => changes.push(value));
  assert.deepEqual(changes, []);
  desktop.matches = true;
  desktop.dispatchEvent(new Event("change"));
  tablet.dispatchEvent(new Event("change"));
  assert.deepEqual(changes, [{
    preview: { isPreview: true, surface: "ticket" },
    viewport: { category: "desktop" },
  }]);
  unsubscribe();
  desktop.matches = false;
  desktop.dispatchEvent(new Event("change"));
  assert.equal(changes.length, 1);
});
