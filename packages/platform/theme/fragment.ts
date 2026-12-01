export const fragmentHeader = "x-cms-fragment";

export const fragmentAttribute = "data-cms-fragment";

const fragmentToken = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

export function publicFragmentName(value: string | null) {
  const name = value?.trim() ?? "";
  if (!fragmentToken.test(name)) return undefined;
  return name;
}

export function extractHtmlFragment(html: string, name: string) {
  if (publicFragmentName(name) !== name) return undefined;
  const opener = new RegExp(`<([a-zA-Z0-9]+)\\b[^>]*\\b${fragmentAttribute}=(["'])${name}\\2[^>]*>`);
  const found = opener.exec(html);
  const tag = found?.[1];
  if (!found || !tag || found.index === undefined) return undefined;
  const token = new RegExp(`<(/?)${tag}\\b[^>]*>`, "g");
  token.lastIndex = found.index;
  let depth = 0;
  let end = -1;
  for (let match = token.exec(html); match; match = token.exec(html)) {
    if (match[1]) {
      depth -= 1;
      if (depth === 0) {
        end = match.index + match[0].length;
        break;
      }
    } else {
      depth += 1;
    }
  }
  return end > found.index ? html.slice(found.index, end) : undefined;
}

export const seoListAttributes = {
  list: { "data-seo-list": "" },
  item: { "data-seo-item": "" },
  name: { "data-seo-name": "" },
  link: { "data-seo-link": "" },
} as const;
