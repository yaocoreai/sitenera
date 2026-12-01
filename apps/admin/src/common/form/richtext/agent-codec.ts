import { z } from "zod";
import type { FormControlAgentCodec } from "../types.ts";

export const richTextAgentCodec = {
  format: "html",
  description: "Rich text is stored as an array of blocks. Read and replace it as HTML with paragraphs, headings, bold, lists and links. Read back the normalized result.",
  input: z.string().max(20000),
  async read(value) {
    if (value != null && !Array.isArray(value)) throw new Error("Invalid rich text value");
    const { richTextToHtml } = await import("../../editor/rich-text/html.ts");
    return richTextToHtml(value ?? []);
  },
  async write(value, current) {
    if (current != null && !Array.isArray(current)) throw new Error("Invalid rich text value");
    const [{ htmlToRichText }, { acceptRichTextChanges }] = await Promise.all([
      import("../../editor/rich-text/html.ts"), import("../../editor/rich-text/codec.ts"),
    ]);
    const parsed = htmlToRichText(value);
    return acceptRichTextChanges(current ?? [], parsed);
  },
} satisfies FormControlAgentCodec;
