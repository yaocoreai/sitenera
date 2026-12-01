import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";

import { previewBridgeScript } from "@platform/theme/preview-bridge-script.ts";

describe("preview bridge", () => {
  it("lets preview controls submit without turning the click into a section selection", () => {
    const dom = new JSDOM(`
      <div data-cms-section="chat">
        <form data-cms-preview-interactive>
          <button type="submit">Send</button>
        </form>
        <button id="launcher">Launcher</button>
      </div>
    `, { runScripts: "outside-only", url: "https://example.test/_preview_" });
    const { window } = dom;
    try {
      window.eval(previewBridgeScript({ revision: 1, templateKey: "page" }));
      const form = window.document.querySelector("form")!;
      let submitted = false;
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        submitted = true;
      });
      form.querySelector("button")!.click();
      assert.equal(submitted, true);
      assert.equal(window.document.querySelector(".cms-preview-section--selected"), null);
      window.document.querySelector<HTMLButtonElement>("#launcher")!.click();
      assert.equal(window.document.querySelector(".cms-preview-section--selected")?.getAttribute("data-cms-section"), "chat");
    } finally {
      window.close();
    }
  });

  it("reports selection and history shortcuts from an embedded preview", () => {
    const dom = new JSDOM("<iframe></iframe>", { runScripts: "outside-only", url: "https://example.test" });
    const frame = dom.window.document.querySelector("iframe")!.contentWindow! as typeof dom.window;
    const messages: unknown[] = [];
    dom.window.postMessage = (message: unknown) => { messages.push(message); };
    try {
      frame.document.body.innerHTML = '<div data-cms-section="page:main:hero"><span>Hero</span></div><input>';
      frame.eval(previewBridgeScript({ revision: 2, templateKey: "page" }));
      messages.length = 0;
      for (const _ of [1, 2]) {
        frame.document.querySelector("span")!.dispatchEvent(new frame.MouseEvent("click", { bubbles: true, cancelable: true }));
      }
      const redo = new frame.KeyboardEvent("keydown", { key: "Z", metaKey: true, shiftKey: true, bubbles: true, cancelable: true });
      const inputUndo = new frame.KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true });
      frame.document.querySelector("span")!.dispatchEvent(redo);
      frame.document.querySelector("input")!.dispatchEvent(inputUndo);
      assert.deepEqual(JSON.parse(JSON.stringify(messages)), [
        { type: "cms.preview.section.select", version: 1, revision: 2, sectionId: "page:main:hero" },
        { type: "cms.preview.section.select", version: 1, revision: 2, sectionId: "page:main:hero" },
        { type: "cms.preview.history", version: 1, revision: 2, direction: "redo" },
      ]);
      assert.equal(redo.defaultPrevented, true);
      assert.equal(inputUndo.defaultPrevented, false);
    } finally {
      dom.window.close();
    }
  });

  it("scrolls to an offscreen section but keeps fixed controls in the viewport", () => {
    const dom = new JSDOM(`
      <div data-cms-section="content"></div>
      <div data-cms-section="layer"><button style="position:fixed">Launcher</button></div>
    `, { runScripts: "outside-only", url: "https://example.test/_preview_" });
    const { window } = dom;
    const { document } = window;
    const scrolls: ScrollToOptions[] = [];
    window.scrollTo = (options) => scrolls.push(options as ScrollToOptions);
    window.matchMedia = () => ({ matches: false }) as MediaQueryList;
    const content = document.querySelector("[data-cms-section='content']")!;
    content.getBoundingClientRect = () => new window.DOMRect(0, 2000, 200, 100);
    const launcher = document.querySelector("button")!;
    launcher.getBoundingClientRect = () => new window.DOMRect(0, 400, 56, 56);
    const activate = (sectionId: string, reveal: boolean) => window.dispatchEvent(new window.MessageEvent("message", {
      source: window.parent,
      data: { type: "cms.preview.section.activate", version: 1, sectionId, reveal },
    }));
    try {
      window.eval(previewBridgeScript({ revision: 1, templateKey: "page" }));
      activate("content", false);
      activate("layer", true);
      assert.equal(launcher.classList.contains("cms-preview-fixed-selected"), true);
      assert.equal(scrolls.length, 0);
      activate("content", true);
      assert.equal(scrolls.length, 1);
      assert.equal(scrolls[0]?.top, 1984);
      assert.equal(scrolls[0]?.behavior, "instant");
      document.documentElement.style.scrollPaddingTop = "72px";
      activate("content", true);
      assert.equal(scrolls[1]?.top, 1928);
    } finally {
      window.close();
    }
  });

  it("restores the scroll position only in the intended revision", () => {
    const dom = new JSDOM("<body></body>", { runScripts: "outside-only", url: "https://example.test/_preview_" });
    const { window } = dom;
    const scrolls: ScrollToOptions[] = [];
    window.scrollTo = (options) => scrolls.push(options as ScrollToOptions);
    const restore = (revision: number) => window.dispatchEvent(new window.MessageEvent("message", {
      source: window.parent,
      data: { type: "cms.preview.scroll.restore", version: 1, revision, top: 800, left: 60 },
    }));
    try {
      window.eval(previewBridgeScript({ revision: 3, templateKey: "page" }));
      restore(2);
      assert.equal(scrolls.length, 0);
      restore(3);
      assert.equal(scrolls.length, 1);
      assert.equal(scrolls[0]?.top, 800);
      assert.equal(scrolls[0]?.left, 60);
      assert.equal(scrolls[0]?.behavior, "instant");
    } finally {
      window.close();
    }
  });

  it("submits theme updates only for the theme bridge target", () => {
    const dom = new JSDOM("<body></body>", { runScripts: "outside-only", url: "https://example.test/_preview_?type=theme&key=theme" });
    const { window } = dom;
    const submissions: string[] = [];
    window.HTMLFormElement.prototype.submit = function () {
      submissions.push((this.elements.namedItem("preview") as HTMLInputElement).value);
    };
    try {
      window.eval(previewBridgeScript({ revision: 0, templateKey: "theme", targetType: "theme" }));
      const update = (target: { type: string; key: string }) => {
        window.dispatchEvent(new window.MessageEvent("message", {
          source: window.parent,
          data: { type: "cms.preview.update", version: 1, revision: 1, target, value: { layout: { contentJson: { settings: {} } } } },
        }));
      };
      update({ type: "template", key: "theme" });
      update({ type: "theme", key: "page" });
      assert.equal(submissions.length, 0);
      update({ type: "theme", key: "theme" });
      assert.equal(submissions.length, 1);
      assert.deepEqual(JSON.parse(submissions[0]!).target, { type: "theme", key: "theme" });
    } finally {
      window.close();
    }
  });

  it("follows in-page links to the preview target and respects a component handling its own link", () => {
    const dom = new JSDOM(`
      <div data-cms-section="page:main:aaa">
        <a id="linked" href="#bbb">Jump</a>
        <a id="handled" href="#ccc">Open contact</a>
        <a id="outbound" href="/other#bbb">Other page</a>
        <a id="disabled" href="#bbb" data-cms-preview-inert>Disabled link</a>
      </div>
      <div data-cms-section="page:main:bbb"><span id="bbb"></span></div>
      <div data-cms-section="page:main:ccc"><span id="ccc"></span></div>
    `, { runScripts: "outside-only", url: "https://example.test/_preview_" });
    const { window } = dom;
    const { document } = window;
    const click = (id: string) => {
      const event = new window.MouseEvent("click", { bubbles: true, cancelable: true });
      document.getElementById(id)?.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
    };
    const selected = () => document.querySelector(".cms-preview-section--selected")?.getAttribute("data-cms-section");
    try {
      window.eval(previewBridgeScript({ revision: 1, templateKey: "page" }));
      document.addEventListener("click", (event) => {
        if (event.target === document.getElementById("handled")) event.preventDefault();
      });
      click("linked");
      assert.equal(selected(), "page:main:bbb");
      click("handled");
      assert.equal(selected(), "page:main:bbb");
      click("outbound");
      assert.equal(selected(), "page:main:aaa");
      click("disabled");
      assert.equal(selected(), "page:main:aaa");
    } finally {
      window.close();
    }
  });
});
