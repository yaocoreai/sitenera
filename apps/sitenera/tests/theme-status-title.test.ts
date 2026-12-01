import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { errorPage } from "@platform/theme/error-page.ts";
import { documentPageContext } from "@platform/theme/page-context.ts";
import type { ErrorPayload } from "@platform/theme/payload.ts";
import { statusTitle } from "@platform/theme/status-title.ts";

describe("error status titles", () => {
  const defaults = { "code.400": "Bad request", "code.default": "Something went wrong" };

  it("uses the definition default, then a stored string, including an empty string", () => {
    assert.equal(statusTitle({}, 400, defaults), "Bad request");
    assert.equal(statusTitle({ "code.400": "Stored" }, 400, defaults), "Stored");
    assert.equal(statusTitle({ "code.400": "" }, 400, defaults), "");
    assert.equal(statusTitle({}, 418, defaults), "Something went wrong");
    assert.equal(statusTitle({ "code.default": "" }, 418, defaults), "");
    assert.equal(statusTitle({ "code.default": "Stored default" }, 418, defaults), "Stored default");
  });

  it("stamps the home link only when the current page URL is present", () => {
    const ticket = "11111111-1111-4111-8111-111111111111";
    const payload = {
      kind: "error",
      status: 404,
      reason: "no-page",
      cache: { mode: "skip", tags: [] },
      preview: true,
      previewTicket: ticket,
      template: {
        id: "error",
        key: "error",
        instanceKey: "error",
        setting: { homeHref: "https://example.com/home" },
        settingBinds: {},
        messages: {},
        slots: {},
      },
      route: { baseUrl: "https://example.com", path: "/missing", url: "https://example.com/missing" },
      locale: { code: "en", og: "en_US", prefixed: false },
    } as ErrorPayload;
    assert.equal(errorPage(payload).homeHref, "https://example.com/home");
    assert.equal(errorPage(payload, "https://example.com/missing").homeHref, "/home?ticket=" + ticket);
    assert.equal(documentPageContext(payload).title, "No page here");
    assert.equal(documentPageContext(payload).entryId, "");
  });
});
