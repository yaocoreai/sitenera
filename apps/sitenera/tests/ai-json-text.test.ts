import assert from "node:assert/strict";
import test from "node:test";
import { readJsonText } from "@service/common/ai/json-text.ts";

test("readJsonText keeps a complete JSON value", () => {
  assert.deepEqual(readJsonText('{"brandName":"Chen Studio"}'), { brandName: "Chen Studio" });
});

test("readJsonText drops a trailing brace after a complete object", () => {
  assert.deepEqual(readJsonText('{"brandName":"\u9648\u5de5\u4f5c\u5ba4"}}'), { brandName: "\u9648\u5de5\u4f5c\u5ba4" });
});

test("readJsonText ignores braces inside strings", () => {
  assert.deepEqual(readJsonText('{"note":"use } here"} extra'), { note: "use } here" });
});

test("readJsonText reads the first JSON value after surrounding text", () => {
  assert.deepEqual(readJsonText('```json\n{"ok":true}\n```'), { ok: true });
});

test("readJsonText preserves quoted templates and Markdown links", () => {
  const text = "{{name}} \u306e [\u8cc7\u6599](https://example.com/docs)";
  assert.equal(readJsonText(JSON.stringify(text)), text);
  assert.equal(readJsonText(["```json", JSON.stringify(text), "```"].join("\n")), text);
});
