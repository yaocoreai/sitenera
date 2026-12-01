import { richTextAgentCodec } from "@admin/common/form/richtext/agent-codec";
import type { FormControlAgentCodec } from "@admin/common/form/types";

export const cmsRichTextAgentCodec: FormControlAgentCodec = {
  format: richTextAgentCodec.format,
  description: "CMS rich text stores content blocks and references. Read and replace content as HTML. Existing data-cms-ref keys identify stored resources and must not be invented; read back normalized HTML.",
  input: richTextAgentCodec.input,
  async read(value) {
    const { isRichTextEditorDocument, normalizeRichTextDocument, sanitizeRichTextDocument } = await import("./editor-document");
    if (value != null && !isRichTextEditorDocument(value)) throw new Error("Invalid rich text document");
    return richTextAgentCodec.read(sanitizeRichTextDocument(normalizeRichTextDocument(value)).content);
  },
  async write(value, current) {
    const [{ isRichTextEditorDocument, normalizeRichTextDocument, sanitizeRichTextDocument, prepareRichTextDocument, usedRichTextReferenceKeys }, { cmsAssetStoredUrl }] = await Promise.all([
      import("./editor-document"), import("../assets/lib/browser-url"),
    ]);
    if (current != null && !isRichTextEditorDocument(current)) throw new Error("Invalid rich text document");
    const document = sanitizeRichTextDocument(normalizeRichTextDocument(current));
    const content = await richTextAgentCodec.write(value, document.content);
    if (!Array.isArray(content)) throw new Error("Invalid rich text content");
    const keys = new Set(document.references.map(({ key }) => key));
    if ([...usedRichTextReferenceKeys(content)].some((key) => !keys.has(key))) throw new Error("Unknown rich text reference");
    return prepareRichTextDocument({ content, references: document.references }, cmsAssetStoredUrl);
  },
};
