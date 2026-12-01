import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const parser = unified().use(remarkParse).use(remarkGfm);

export type MarkdownTree = {
  type?: string;
  url?: unknown;
  title?: string | null;
  identifier?: string;
  children?: MarkdownTree[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
};

export const markdownReferenceDestination = /^cms-ref:([A-Za-z0-9_-]+)$/;

export function parseMarkdown(source: string) {
  return parser.parse(source) as MarkdownTree;
}
