import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  changedBatchSeo,
  changedBatchValues,
  changedEntryFields,
  entryBatchLocaleSeo,
  entryBatchPageSeo,
  entryBatchUpdate,
  type BatchSeoForm,
  type EntryBatchEntry,
} from "../src/features/cms/modules/lib/site-module-entry-batch.ts";

function entry(page: EntryBatchEntry["page"], extras: Partial<EntryBatchEntry> = {}): EntryBatchEntry {
  return {
    id: "entry-1",
    parentEntryId: "parent-1",
    status: "active",
    revision: 4,
    remark: page?.remark ?? null,
    page,
    ...extras,
  };
}

const page = {
  routeKey: "/hello",
  fullPath: "/blog/hello",
  templateKey: "article",
  remark: "note",
};

describe("entry batch update", () => {
  it("omits fields that already match", () => {
    assert.equal(entryBatchUpdate(entry(page), {
      parentEntryId: "parent-1",
      templateKey: "article",
      remark: "note",
      status: "active",
    }), undefined);
  });

  it("sends only a changed parent, including a cleared parent", () => {
    assert.deepEqual(entryBatchUpdate(entry(page), { parentEntryId: "parent-2" }), {
      entryId: "entry-1",
      expectedRevision: 4,
      parentEntryId: "parent-2",
    });
    assert.deepEqual(entryBatchUpdate(entry(page), { parentEntryId: null }), {
      entryId: "entry-1",
      expectedRevision: 4,
      parentEntryId: null,
    });
  });

  it("keeps the entry path and remark when only the template changes", () => {
    assert.deepEqual(entryBatchUpdate(entry(page), { templateKey: "landing" }), {
      entryId: "entry-1",
      expectedRevision: 4,
      page: { routeKey: "/hello", templateKey: "landing" },
    });
  });

  it("clears the remark without replacing the template", () => {
    assert.deepEqual(entryBatchUpdate(entry(page), { remark: null }), {
      entryId: "entry-1",
      expectedRevision: 4,
      remark: null,
    });
  });

  it("sends status without a page payload", () => {
    assert.deepEqual(entryBatchUpdate(entry(page), { status: "inactive" }), {
      entryId: "entry-1",
      expectedRevision: 4,
      status: "inactive",
    });
  });

  it("keeps the home page path when its stored route key is empty", () => {
    const home = entry({ routeKey: "", fullPath: "/", templateKey: "home", remark: null });
    assert.deepEqual(entryBatchUpdate(home, { templateKey: "landing" }), {
      entryId: "entry-1",
      expectedRevision: 4,
      page: { routeKey: "/", templateKey: "landing" },
    });
  });

  it("updates a model remark without a page", () => {
    assert.deepEqual(entryBatchUpdate(entry(null), { remark: "next" }), { entryId: "entry-1", expectedRevision: 4, remark: "next" });
  });
});

describe("changed entry fields", () => {
  const baseline = entry(page);

  it("returns nothing when the form still matches the baseline", () => {
    assert.deepEqual(changedEntryFields(baseline, {
      parentEntryId: "parent-1",
      templateKey: "article",
      remark: "note",
      status: "active",
    }), {});
  });

  it("returns only the fields that differ from the baseline", () => {
    assert.deepEqual(changedEntryFields(baseline, {
      parentEntryId: null,
      templateKey: "article",
      remark: null,
      status: "inactive",
    }), {
      parentEntryId: null,
      remark: null,
      status: "inactive",
    });
  });

  it("ignores fields the form does not include", () => {
    assert.deepEqual(changedEntryFields(baseline, { status: "active" }), {});
  });
});

describe("changed batch form values", () => {
  const before = {
    parentEntryId: "parent-1" as string | null,
    templateKey: "article",
    remark: "note" as string | null,
    status: "active" as const,
    properties: { title: "Hello", detail: { content: [] } },
  };

  it("returns nothing when the form values are unchanged", () => {
    assert.deepEqual(changedBatchValues(before, {
      ...before,
      properties: { title: "Hello", detail: { content: [] } },
    }), {});
  });

  it("returns only the form fields that differ", () => {
    assert.deepEqual(changedBatchValues(before, {
      ...before,
      remark: null,
      properties: { title: "Hello", detail: { content: ["edited"] } },
    }), {
      remark: null,
      properties: { detail: { content: ["edited"] } },
    });
  });
});

describe("changed batch SEO", () => {
  const recipe = { title: "Hello" };
  const before: BatchSeoForm = {
    includeInSitemap: true,
    noindex: false,
    recipeText: JSON.stringify(recipe),
    locales: [
      { locale: "en", title: "A", description: "", keywords: "", image: null, noindex: false },
      { locale: "zh", title: "\u7532", description: "\u8bf4\u660e", keywords: "", image: { id: "img-1", reference: "asset.image" }, noindex: false },
    ],
  };

  it("ignores recipe formatting and unchanged locale text", () => {
    assert.deepEqual(changedBatchSeo(before, {
      ...before,
      recipeText: JSON.stringify(recipe, null, 2),
      locales: before.locales.map((item) => item.locale === "en" ? { ...item, title: "A " } : item),
    }), { localeIssues: [] });
  });

  it("returns only the SEO fields that differ", () => {
    const result = changedBatchSeo(before, {
      ...before,
      includeInSitemap: false,
      recipeText: "",
      locales: before.locales.map((item) => item.locale === "en" ? { ...item, title: "B", noindex: true } : item),
    });
    assert.deepEqual(result, {
      patch: {
        includeInSitemap: false,
        content: null,
        locales: { en: { title: "B", noindex: true } },
      },
      localeIssues: [],
    });
  });

  it("blocks an invalid recipe and an overlong title without dropping other changes", () => {
    const result = changedBatchSeo(before, {
      ...before,
      noindex: true,
      recipeText: "[]",
      locales: before.locales.map((item) => item.locale === "zh"
        ? { ...item, title: "\u7532".repeat(513), description: "\u65b0\u8bf4\u660e" }
        : item),
    });
    assert.equal(result.recipeIssue, "Template content must be a JSON object.");
    assert.deepEqual(result.localeIssues, [{ index: 1, field: "title", message: "Use at most 512 characters" }]);
    assert.deepEqual(result.patch, {
      noindex: true,
      locales: { zh: { description: "\u65b0\u8bf4\u660e" } },
    });
  });
});

describe("entry batch SEO merge", () => {
  const currentPage = { includeInSitemap: true, noindex: false, content: { title: "Keep" } };
  const currentLocale = {
    title: "A",
    description: "Keep",
    keywords: null,
    image: { id: "img-1", reference: "asset.image" },
    noindex: false,
  };

  it("keeps the page fields that were not in the patch", () => {
    assert.deepEqual(entryBatchPageSeo(currentPage, { noindex: true }), {
      includeInSitemap: true,
      noindex: true,
      content: { title: "Keep" },
    });
    assert.equal(entryBatchPageSeo(currentPage, { noindex: false }), undefined);
  });

  it("keeps locale columns that were not in the patch and skips an equal result", () => {
    assert.deepEqual(entryBatchLocaleSeo(currentLocale, { title: null }), {
      title: null,
      description: "Keep",
      keywords: null,
      image: { id: "img-1", reference: "asset.image" },
      noindex: false,
    });
    assert.equal(entryBatchLocaleSeo(currentLocale, { title: "A" }), undefined);
    assert.deepEqual(entryBatchLocaleSeo(undefined, { title: "B" }), {
      title: "B",
      description: null,
      keywords: null,
      image: null,
      noindex: false,
    });
  });
});
