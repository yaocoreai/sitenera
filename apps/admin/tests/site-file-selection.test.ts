import assert from "node:assert/strict";
import test from "node:test";
import { siteFileIsServed, type SiteFileSelectorRow } from "@admin/features/cms/files/lib/site-file-selection.ts";

function file(overrides: Partial<SiteFileSelectorRow>): SiteFileSelectorRow {
  return {
    id: "file",
    path: "/indexnow-key.txt",
    domainId: null,
    contentType: "text/plain",
    contentKind: "text",
    updatedAt: "2026-01-01T00:00:00.000Z",
    text: "indexnow-key",
    ...overrides,
  };
}

test("a resolved IndexNow key is judged from that file alone", () => {
  assert.equal(siteFileIsServed(file({}), { domainId: "domain", indexNowKey: true }), true);
});

test("a file bound to another domain is not served", () => {
  assert.equal(siteFileIsServed(file({ domainId: "other" }), { domainId: "domain", indexNowKey: true }), false);
});
