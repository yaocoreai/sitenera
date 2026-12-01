import assert from "node:assert/strict";
import test from "node:test";

import { materializeShellIdentity } from "@admin/common/shell/shell-materializer.ts";
import type { AdminShellIdentity } from "@admin/common/shell/shell.ts";
import {
  siteClosedLabel,
  siteShellIconPath,
  siteShellIdentityPatch,
} from "@admin/features/cms/site/lib/site-shell-identity.ts";
import type { SiteRow } from "@admin/features/cms/site/lib/site.ts";

const fallback: AdminShellIdentity = {
  visual: { type: "icon", icon: function Mark() { return null; } },
  title: "Sitenera",
  description: "Admin",
};

function site(status: "active" | "inactive", remark = "Example", host = "example.com"): Pick<SiteRow, "remark" | "status" | "domains"> {
  return {
    remark,
    status,
    domains: host ? [{
      id: "domain",
      host,
      defaultLocale: null,
      canonicalPolicy: "independent",
      redirectTo: null,
      redirectStatusCode: null,
      recoveryEnabled: false,
      indexNowFileId: null,
      sortOrder: 0,
      revision: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    }] : [],
  };
}

test("the shell icon uses the admin public icon address", () => {
  assert.equal(siteShellIconPath, "/_/public/admin/icon");
});

test("an open site keeps its host and omits status", () => {
  assert.deepEqual(siteShellIdentityPatch(site("active"), "https://cdn.example/logo.png"), {
    title: "Example",
    description: "example.com",
    imageUrl: "https://cdn.example/logo.png",
  });
  assert.equal(siteShellIdentityPatch(site("active", ""), undefined), undefined);
  assert.deepEqual(siteShellIdentityPatch(site("active", ""), undefined, "Example Company"), {
    title: "Example Company",
    description: "example.com",
  });
  assert.equal(siteShellIdentityPatch(site("active"), undefined, "Example Company")?.title, "Example");
});

test("a closed site shows the closed status instead of its host", () => {
  const patch = siteShellIdentityPatch(site("inactive"), undefined);
  assert.deepEqual(patch, { title: "Example", description: siteClosedLabel });
  const identity = materializeShellIdentity(fallback, [{
    surface: "shell-identity",
    identity: { title: patch?.title, description: patch?.description },
  }]);
  assert.equal(identity.title, "Example");
  assert.equal(identity.description, siteClosedLabel);
  assert.equal(identity.visual, fallback.visual);
});

test("a site image replaces the fallback icon", () => {
  const identity = materializeShellIdentity(fallback, [{
    surface: "shell-identity",
    identity: { visual: { type: "image", src: "https://cdn.example/logo.png", alt: "Example" } },
  }]);
  assert.deepEqual(identity.visual, { type: "image", src: "https://cdn.example/logo.png", alt: "Example" });
  assert.equal(identity.title, "Sitenera");
  assert.equal(identity.description, "Admin");
});
