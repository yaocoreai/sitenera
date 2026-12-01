import type { JsonValue } from "@platform/schema/index.ts";

export function readJsonText(text: string): JsonValue {
  const fenced = /^\s*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(text);
  if (fenced) text = fenced[1]!;
  if (text.trimStart().startsWith('"')) return JSON.parse(text) as JsonValue;
  const start = text.search(/[{[]/);
  if (start < 0) return JSON.parse(text) as JsonValue;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") inString = true;
    else if (char === "{" || char === "[") depth += 1;
    else if (char === "}" || char === "]") {
      depth -= 1;
      if (depth === 0) return JSON.parse(text.slice(start, index + 1)) as JsonValue;
    }
  }
  return JSON.parse(text.slice(start)) as JsonValue;
}
