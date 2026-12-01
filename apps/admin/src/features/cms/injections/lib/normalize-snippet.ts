import { parse } from "@babel/parser";
import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { validInjectionMarkup } from "./markup.ts";

export function normalizeSnippet(value: string, forbidden: (value: string) => boolean): string | undefined {
  const code = value.trim();
  if (!code || forbidden(code)) return undefined;
  if (validInjectionMarkup(code)) {
    const fragment = parseFragment(code, { scriptingEnabled: false });
    function validScripts(node: DefaultTreeAdapterTypes.ChildNode): boolean {
      if (!("tagName" in node)) return true;
      if (node.tagName === "script") {
        const type = node.attrs.find((attr) => attr.name === "type")?.value.toLowerCase().trim();
        if (!type || type === "module" || type === "text/javascript" || type === "application/javascript") {
          const source = node.childNodes.map((child) => "value" in child ? child.value : "").join("");
          try { parse(source, { sourceType: type === "module" ? "module" : "script" }); }
          catch { return false; }
        }
      }
      return node.childNodes.every(validScripts) && (!("content" in node) || node.content.childNodes.every(validScripts));
    }
    return fragment.childNodes.every(validScripts) ? code : undefined;
  }
  // Markup-shaped input must be fixed rather than being turned into JavaScript.
  if (/^\s*</.test(code) || /<\/[a-z]/i.test(code)) return undefined;
  try {
    const program = parse(code, { sourceType: "script", allowReturnOutsideFunction: false }).program;
    if (!program.body.length || program.body.every((statement) =>
      statement.type === "ExpressionStatement" &&
      (statement.expression.type === "Identifier" || statement.expression.type.endsWith("Literal"))
    )) return undefined;
    const wrapped = `<script>\n${code}\n</script>`;
    return validInjectionMarkup(wrapped) ? wrapped : undefined;
  } catch {
    return undefined;
  }
}

