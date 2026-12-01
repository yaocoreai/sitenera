import assert from "node:assert/strict";
import test from "node:test";

import { nextDraftBaseline } from "@admin/features/cms/theme/data/draft-baseline.ts";

test("the first draft sample is only a baseline", () => {
  const values = { title: "Hello" };
  const first = nextDraftBaseline(null, values, "title");
  assert.equal(first.changed, false);
  assert.equal(first.baseline.value, "Hello");
});

test("a repeated primitive does not publish again", () => {
  const first = nextDraftBaseline(null, { title: "Hello" }, "title");
  const again = nextDraftBaseline(first.baseline, { title: "Hello" }, "title");
  assert.equal(again.changed, false);
  const edited = nextDraftBaseline(again.baseline, { title: "Hello!" }, "title");
  assert.equal(edited.changed, true);
});

test("an array edit publishes without treating a new wrapper of the same items as unchanged", () => {
  const slides = [{ id: "1", title: "A", body: { content: [] } }];
  const first = nextDraftBaseline(null, { slides }, "slides");
  const same = nextDraftBaseline(first.baseline, { slides }, "slides");
  assert.equal(same.changed, false);
  const nextSlides = [{ ...slides[0], title: "B" }];
  const edited = nextDraftBaseline(same.baseline, { slides: nextSlides }, "slides");
  assert.equal(edited.changed, true);
  assert.equal(edited.baseline.value, nextSlides);
});

test("a nameless update still compares the whole form by content", () => {
  const first = nextDraftBaseline(null, { title: "A", slides: [{ id: "1" }] });
  const same = nextDraftBaseline(first.baseline, { title: "A", slides: [{ id: "1" }] });
  assert.equal(same.changed, false);
  const edited = nextDraftBaseline(same.baseline, { title: "B", slides: [{ id: "1" }] });
  assert.equal(edited.changed, true);
});
