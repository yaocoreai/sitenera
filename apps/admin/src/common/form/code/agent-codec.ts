import { z } from "zod";
import { jsonAgentCodec } from "../json-agent-codec.ts";

export function readCodeLanguages(props: Record<string, unknown> | undefined): string[] {
  const value = props?.languages;
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value
    : ["plaintext", "html", "css", "javascript", "jsx", "typescript", "tsx", "json", "markdown"];
}

export function codeAgentCodec(props: Record<string, unknown> | undefined) {
  if (props?.structured !== true) return;
  const languages = readCodeLanguages(props);
  if (!languages.length) return;
  return jsonAgentCodec(`Stored code object with content and language. Allowed languages: ${languages.join(", ")}.`,
    z.strictObject({ language: z.enum(languages), content: z.string() }));
}
