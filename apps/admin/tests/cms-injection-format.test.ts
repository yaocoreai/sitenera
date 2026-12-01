import { strict as assert } from "node:assert";
import { test } from "node:test";
import { normalizeSnippet } from "../src/features/cms/injections/lib/normalize-snippet.ts";
import { validInjectionMarkup } from "../../../packages/service/features/cms/injection/markup.ts";

test("injection markup requires complete nested elements and no outside text", () => {
  for (const code of ["<script>window.x=1</script>", "<noscript><img src='x'></noscript>", "<!-- note --><script src='x'></script>", "<div><span>text</span></div>"]) {
    assert.equal(validInjectionMarkup(code), true, code);
  }
  for (const code of ["text", "<div><span></div>", "<script>foo()", "<div></div></span>", "<div></div>text", "<div><br></span></div>"]) {
    assert.equal(validInjectionMarkup(code), false, code);
  }
});

test("admin wraps valid JavaScript and rejects text or broken code", () => {
  const normalize = (code: string) => normalizeSnippet(code, () => false);
  assert.equal(normalize("window.x = 1;"), "<script>\nwindow.x = 1;\n</script>");
  assert.equal(normalize("<script>window.x = 1;</script>"), "<script>window.x = 1;</script>");
  for (const code of ["hello", "some plain text", "const x =", "<div>", "<script>const x =</script>", "<script>ok()</script> text", "alert('</script>')"]) {
    assert.equal(normalize(code), undefined, code);
  }
});
