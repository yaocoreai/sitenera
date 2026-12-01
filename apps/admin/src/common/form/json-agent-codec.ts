import { z } from "zod";
import type { FormControlAgentCodec, FormControlAgentContext } from "./types.ts";

export function jsonAgentCodec(description: string, schema: z.ZodType | ((context: FormControlAgentContext) => z.ZodType)) {
  return {
    format: "json",
    description,
    input: z.string().max(20000).describe("JSON source text."),
    async read(value) { return JSON.stringify(value ?? null); },
    async write(value, _current, context) {
      const parsed = JSON.parse(value, (key, candidate: unknown) => {
        if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error("Unsupported JSON key");
        return candidate;
      });
      return (typeof schema === "function" ? schema(context) : schema).parse(parsed);
    },
  } satisfies FormControlAgentCodec;
}
