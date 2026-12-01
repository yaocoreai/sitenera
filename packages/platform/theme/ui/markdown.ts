import type { Element, Properties, Root } from "hast";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import type { VFile } from "vfile";

import type { PagePayload } from "../payload.ts";
import { markdownAssetsFromDocument, parkMarkdownAssetReferences, renderMarkdownAssets, type MarkdownAsset } from "./markdown-assets.ts";

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { clobberPrefix: "" })
  .use(parkMarkdownAssetReferences)
  .use(resolveUrls)
  .use(sanitizeMarkdown)
  .use(renderMarkdownAssets)
  .use(rehypeStringify);

function sanitizeMarkdown() {
  return (tree: Root, file: VFile) => {
    const prefix = typeof file.data.idPrefix === "string" ? file.data.idPrefix : "user-content-";
    const sanitized = rehypeSanitize({ ...defaultSchema, clobberPrefix: prefix })(tree);
    visit(sanitized as Walk, (node) => {
      const props = node.properties;
      if (node.tagName !== "a" || !props) return;
      if (!Object.hasOwn(props, "dataFootnoteRef") && !Object.hasOwn(props, "dataFootnoteBackref")) return;
      if (typeof props.href === "string" && props.href.startsWith("#")) props.href = `#${prefix}${props.href.slice(1)}`;
    });
    return sanitized;
  };
}

function resolveUrls() {
  return (tree: Root, file: VFile) => {
    const baseUrl = file.data.baseUrl;
    if (typeof baseUrl !== "string" || !baseUrl) return;
    visit(tree as Walk, (node) => {
      if (node.tagName !== "a" && node.tagName !== "img") return;
      const key = node.tagName === "a" ? "href" : "src";
      const value = node.properties?.[key];
      if (typeof value !== "string" || !value || value.startsWith("#")) return;
      try { node.properties![key] = new URL(value, baseUrl).href; } catch {   }
    });
  };
}

type Walk = { type: string; tagName?: string; properties?: Properties; children?: Walk[] };

function visit(node: Walk, handle: (node: Element) => void) {
  if (node.type === "element") handle(node as Element);
  for (const child of node.children ?? []) visit(child, handle);
}

export function markdownHtml(value: unknown, options: { baseUrl?: string; idPrefix?: string; assets?: ReadonlyMap<string, MarkdownAsset>; payload?: PagePayload; pageUrl?: string } = {}) {
  const source = markdownSource(value);
  if (source === undefined) return "";
  const assets = options.assets ?? markdownAssetsFromDocument(value, options.payload, options.pageUrl);
  return String(processor.processSync({ value: source, data: { baseUrl: options.baseUrl, idPrefix: options.idPrefix, assets } }));
}

function markdownSource(value: unknown) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as { kind?: unknown; content?: unknown };
  return record.kind === "markdown" && typeof record.content === "string" ? record.content : undefined;
}
