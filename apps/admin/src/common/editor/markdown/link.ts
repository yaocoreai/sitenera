import { defaultSchema } from "rehype-sanitize";

export function isMarkdownLinkHref(href: string) {
  if (!href || Array.from(href).some((character) => character < " " || character === "\x7f")) return false;
  try {
    const url = new URL(href, "https://example.invalid/");
    return defaultSchema.protocols?.href?.includes(url.protocol.slice(0, -1)) === true;
  } catch {
    return false;
  }
}

export function markdownLinkSnippet(title: string, href: string) {
  const label = title.replace(/[\r\n]+/g, " ").replace(/[\\[\]&|<>]/g, "\\$&");
  return `[${label}](${markdownLinkDestination(href)})`;
}

export function markdownLinkDestination(href: string) {
  const escaped = href.replace(/^[a-z][a-z\d+.-]*:/i, (scheme) => scheme.toLowerCase()).replace(/[\\&|<>]/g, "\\$&");
  return /[\s()<>]/.test(href) ? `<${escaped}>` : escaped;
}
