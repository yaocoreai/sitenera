import { z } from "zod";
import type { FormControlAgentCodec } from "@admin/common/form/types";

export const cmsHtmlAgentCodec: FormControlAgentCodec = {
  format: "html",
  description: "Stored CMS HTML source. Use the source editor to make changes.",
  async read(value) {
    const { isHtmlEditorDocument, normalizeHtmlDocument } = await import("./editor-document");
    if (value != null && !isHtmlEditorDocument(value)) throw new Error("Invalid HTML document");
    return normalizeHtmlDocument(value).content;
  },
};

export const cmsMarkdownAgentCodec: FormControlAgentCodec = {
  format: "markdown",
  description: "Stored Markdown source and resource references. Keep existing cms-ref keys for resources you want to retain.",
  input: z.string().max(20000),
  async read(value) {
    const { isMarkdownEditorDocument, normalizeMarkdownDocument } = await import("./editor-document");
    if (value != null && !isMarkdownEditorDocument(value)) throw new Error("Invalid Markdown document");
    return normalizeMarkdownDocument(value).content;
  },
  async write(value, current) {
    const [{ isMarkdownEditorDocument, normalizeMarkdownDocument, sanitizeMarkdownDocument }, { markdownReferenceKeys }] = await Promise.all([
      import("./editor-document"), import("@admin/common/editor/markdown/assets"),
    ]);
    if (current != null && !isMarkdownEditorDocument(current)) throw new Error("Invalid Markdown document");
    const document = normalizeMarkdownDocument(current);
    const keys = new Set(document.references.map(({ key }) => key));
    if ([...markdownReferenceKeys(value)].some((key) => !keys.has(key))) throw new Error("Unknown Markdown reference");
    return sanitizeMarkdownDocument({ ...document, content: value });
  },
};
