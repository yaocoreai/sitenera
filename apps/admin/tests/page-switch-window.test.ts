import assert from "node:assert/strict";
import test from "node:test";
import {
  orderPagesForNavigation,
  orderedPageSwitchPages,
  pageNavigationTargets,
  pageSwitchBatches,
  pageSwitchBatchSize,
  pageSwitchOwnedPages,
  visiblePageSwitchPages,
  type PageSwitchListItem,
} from "@admin/features/cms/theme/lib/page-switch-window.ts";

function page(id: string, title = id, path = `/${id}`, remark: string | null = null): PageSwitchListItem {
  return { id, title, path, remark };
}

test("editor page navigation follows the module management list's default order", () => {
  const recent = "2026-06-02T12:00:00.000Z";
  const pages = [
    { id: "older", createdAt: "2026-06-01T12:00:00.000Z", sortOrder: 100 },
    { id: "b", createdAt: recent, sortOrder: 10 },
    { id: "lower", createdAt: recent, sortOrder: 1 },
    { id: "a", createdAt: recent, sortOrder: 10 },
  ];

  assert.deepEqual(orderPagesForNavigation(pages).map(({ id }) => id), ["a", "b", "lower", "older"]);
  assert.deepEqual(pages.map(({ id }) => id), ["older", "b", "lower", "a"]);
});

test("editor page navigation returns the first page and available neighbors", () => {
  const [first, middle, last] = [page("first"), page("middle"), page("last")];
  const pages = [first, middle, last];

  assert.deepEqual(pageNavigationTargets(pages, first.id), { firstPage: undefined, previousPage: undefined, nextPage: middle });
  assert.deepEqual(pageNavigationTargets(pages, middle.id), { firstPage: first, previousPage: first, nextPage: last });
  assert.deepEqual(pageNavigationTargets(pages, last.id), { firstPage: first, previousPage: middle, nextPage: undefined });
  for (const [list, id] of [[[], null], [[first], first.id], [pages, "missing"], [pages, null]] as const) {
    assert.deepEqual(pageNavigationTargets(list, id), { firstPage: undefined, previousPage: undefined, nextPage: undefined });
  }
});

test("the current module reuses the editor page list until a refresh", () => {
  const pages = [page("home")];
  assert.equal(pageSwitchOwnedPages({
    moduleId: "page",
    ownerId: "page",
    loading: false,
    pages,
    reload: false,
  }), pages);
  assert.equal(pageSwitchOwnedPages({
    moduleId: "page",
    ownerId: "article",
    loading: false,
    pages,
    reload: false,
  }), undefined);
  assert.equal(pageSwitchOwnedPages({
    moduleId: "page",
    ownerId: "page",
    loading: false,
    error: "Unable to load pages",
    pages,
    reload: false,
  }), undefined);
  assert.equal(pageSwitchOwnedPages({
    moduleId: "page",
    ownerId: "page",
    loading: false,
    pages,
    reload: true,
  }), undefined);
});

test("page switch lists the selected page first without dropping the others", () => {
  const pages = [page("a"), page("b"), page("selected"), page("c")];
  const ordered = orderedPageSwitchPages(pages, "  ", "selected");
  assert.deepEqual(ordered.map((item) => item.id), ["selected", "a", "b", "c"]);
});

test("page switch search keeps the selected match first and ignores pages outside the query", () => {
  const pages = [
    page("a", "Alpha", "/alpha", "first"),
    page("selected", "Current", "/current", "Needle"),
    page("b", "Beta", "/beta"),
    page("c", "Other", "/needle-path"),
  ];
  assert.deepEqual(
    orderedPageSwitchPages(pages, "  NeEdle ", "selected").map((item) => item.id),
    ["selected", "c"],
  );
  assert.deepEqual(orderedPageSwitchPages(pages, "beta", "selected").map((item) => item.id), ["b"]);
  assert.deepEqual(orderedPageSwitchPages(pages, "current", "missing").map((item) => item.id), ["selected"]);
});

test("page switch window resolves only the first batch until more rows are revealed", () => {
  const ordered = orderedPageSwitchPages(
    Array.from({ length: 30 }, (_, index) => page(`p${String(index).padStart(2, "0")}`)),
    "",
    "p29",
  );
  const first = visiblePageSwitchPages(ordered, pageSwitchBatchSize);
  assert.equal(pageSwitchBatchSize, 12);
  assert.equal(first[0]?.id, "p29");
  assert.equal(first.length, 12);
  assert.equal(first.some((item) => item.id === "p20"), false);
  assert.deepEqual(
    pageSwitchBatches(visiblePageSwitchPages(ordered, pageSwitchBatchSize * 2), pageSwitchBatchSize).map((batch) => batch.length),
    [12, 12],
  );
  assert.equal(pageSwitchBatches(first, pageSwitchBatchSize)[0]?.[0]?.id, "p29");
});
