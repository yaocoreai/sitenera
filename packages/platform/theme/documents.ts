export { sitemapXml } from "../http/sitemap-xml.ts";
import { asRecord, readString } from "./refs.ts";
import { escapeHtml } from "./ui/rich-text.ts";

export function manifestBody(path: string, contentType: string, document: unknown): string {
  if (contentType.includes("json")) return `${JSON.stringify(document)}\n`;
  if (typeof document === "string") return document;
  const root = path.endsWith("browserconfig.xml") ? "browserconfig" : "document";
  return `<?xml version="1.0" encoding="UTF-8"?>\n${xmlNode(root, document)}\n`;
}

function xmlNode(name: string, value: unknown): string {
  const tag = name.replace(/[^A-Za-z0-9_-]/g, "") || "item";
  if (Array.isArray(value)) return value.map((item) => xmlNode(tag, item)).join("");
  const record = asRecord(value);
  if (!record) return `<${tag}>${xml(value == null ? "" : String(value))}</${tag}>`;
  const inner = Object.entries(record).map(([key, item]) => xmlNode(key, item)).join("");
  return `<${tag}>${inner}</${tag}>`;
}

function xml(value: string): string {
  return escapeHtml(readString(value)).replaceAll("'", "&apos;");
}
