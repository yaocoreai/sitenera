import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isChatPreview, readChatWindow, type ChatAppearance, type ChatCopy } from "@platform/theme/chat/load.ts";
import { isSectionExamplePreview, isSectionPreview, themePreviewAttributes, themePreviewContext, themeSurface } from "@platform/theme/surface.ts";
import { sectionPreviewPayload } from "@platform/theme/section-preview.ts";

describe("theme surface", () => {
  it("distinguishes preview surfaces from confirmed preview state", () => {
    const origin = "http://localhost:3000";
    const ticket = "11111111-1111-4111-8111-111111111111";
    const fixtures = [
      ["/test", "live", false],
      [`/test?ticket=${ticket}`, "live", false],
      [`/test?ticket=${ticket}`, "ticket", true],
      ["/_preview_?type=template", "page", true],
      ["/_preview_?type=section", "section", true],
      ["/_preview_?type=theme", "theme", true],
      ["/_preview_?type=template&content=slots", "slots", true],
      ["/_preview_?type=template", "page", false],
    ] as const;
    for (const [path, surface, isPreview] of fixtures) {
      const url = new URL(path, origin);
      const payload = { preview: isPreview, previewTicket: url.searchParams.has("ticket") ? ticket : undefined };
      assert.deepEqual(themePreviewContext(url, payload), { surface, isPreview });
      assert.deepEqual(themePreviewAttributes(url, payload), {
        "data-cms-preview": isPreview ? "1" : undefined,
        "data-cms-preview-surface": isPreview ? surface : undefined,
        "data-cms-preview-ticket": isPreview ? payload.previewTicket : undefined,
        "data-cms-viewport-category": undefined,
      });
    }
  });

  it("reads the component picker from the preview URL", () => {
    const url = new URL("http://localhost:3000/_preview_?type=section&key=chat&vw=1600&vh=900");
    assert.equal(themeSurface(url), "section");
  });

  it("reads the editor canvas as the page surface", () => {
    const url = new URL("http://localhost:3000/_preview_?type=template&key=page&vw=1600&vh=900");
    assert.equal(themeSurface(url), "page");
  });

  it("uses the payload to isolate chat previews and keeps the component picker static", () => {
    const copy: ChatCopy = {
      title: "Chat",
      open: "Chat",
      close: "Close",
      send: "Send",
      placeholder: "Ask a question",
      pending: "Replying…",
    };
    const appearance: ChatAppearance = { name: "Support", launcherIcon: "", closeIcon: "", avatar: "" };
    const page = { locale: { code: "en" } };
    const preview = { ...page, preview: true as const };
    const live = new URL("http://localhost:3000/");
    assert.equal(readChatWindow(page, live, copy, appearance)?.preview, false);
    const canvas = new URL("http://localhost:3000/_preview_?type=template&key=page");
    assert.equal(readChatWindow(preview, canvas, copy, appearance)?.preview, true);
    const ticketUrl = new URL("http://localhost:3000/?ticket=11111111-1111-4111-8111-111111111111");
    assert.equal(readChatWindow(preview, ticketUrl, copy, appearance)?.preview, true);
    assert.equal(readChatWindow(page, ticketUrl, copy, appearance)?.preview, false);
    const picker = new URL("http://localhost:3000/_preview_?type=section&key=chat");
    assert.equal(readChatWindow(preview, picker, copy, appearance), undefined);
  });

  it("keeps the chat window on the page canvas and the live page", () => {
    const picker = new URL("http://localhost:3000/_preview_?type=section&key=chat");
    const canvas = new URL("http://localhost:3000/_preview_?type=template&key=page");
    const live = new URL("http://localhost:3000/");
    assert.equal(isChatPreview(picker), true);
    assert.equal(isChatPreview(canvas), false);
    assert.equal(isChatPreview(live), false);
  });

  it("keeps a published page live", () => {
    assert.equal(themeSurface(new URL("http://localhost:3000/")), "live");
  });

  it("keeps a normal address live when it carries a ticket", () => {
    const url = new URL("http://localhost:3000/?ticket=11111111-1111-4111-8111-111111111111");
    assert.equal(themeSurface(url), "live");
    assert.equal(isSectionPreview(url, { preview: true, entry: { id: "" } }), false);
    assert.equal(isSectionPreview(url, { preview: true }), false);
  });

  it("uses sample content only for the component picker or a preview without an entry", () => {
    const picker = new URL("http://localhost:3000/_preview_?type=section&key=list1");
    const canvas = new URL("http://localhost:3000/_preview_?type=template&key=page");
    const live = new URL("http://localhost:3000/products");
    assert.equal(isSectionPreview(picker, { preview: true, entry: { id: "" } }), true);
    assert.equal(isSectionPreview(picker, { preview: true, entry: { id: "entry-1" } }), true);
    assert.equal(isSectionPreview(canvas, { preview: true, entry: { id: "entry-1" } }), false);
    assert.equal(isSectionPreview(canvas, { preview: true, entry: { id: "" } }), true);
    assert.equal(isSectionPreview(live, { entry: { id: "entry-1" } }), false);
    assert.equal(isSectionPreview(live, { preview: true, entry: { id: "entry-1" } }), false);
    assert.equal(isSectionPreview(live, { preview: true, entry: { id: "" } }), false);
  });

  it("uses sample component content on GET and submitted settings on POST", () => {
    const sample = sectionPreviewPayload("http://localhost:3000", true);
    const configured = sectionPreviewPayload("http://localhost:3000", false);
    const picker = new URL("http://localhost:3000/_preview_?type=section&key=product3");

    assert.equal(isSectionPreview(picker, sample), true);
    assert.equal(isSectionPreview(picker, configured), true);
    assert.equal(isSectionExamplePreview(picker, sample), true);
    assert.equal(isSectionExamplePreview(picker, configured), false);
    assert.equal(isSectionExamplePreview(new URL("http://localhost:3000/_preview_?type=template&key=page"), {}), true);
  });
});
