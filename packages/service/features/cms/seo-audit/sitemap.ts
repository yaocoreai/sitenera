import { SaxesParser } from "saxes";
import { createMediaRss } from "./sitemap-mrss.ts";

const atom = "http://www.w3.org/2005/Atom";
const sitemap = "http://www.sitemaps.org/schemas/sitemap/0.9";
const xhtml = "http://www.w3.org/1999/xhtml";
const image = "http://www.google.com/schemas/sitemap-image/1.1";
const video = "http://www.google.com/schemas/sitemap-video/1.1";
const videoFields = new Set(["thumbnail_loc", "title", "description", "content_loc", "player_loc", "duration"]);
type SitemapFormat = "sitemapindex" | "urlset" | "text" | "rss" | "atom";
export type SitemapAlternate = { hreflang: string; href: string };
export type SitemapAlternates = Map<string, SitemapAlternate[]>;
export type SitemapMedia = { kind: "image" | "video" | "mrss"; fields: Map<string, string[]>; nestedFields: Set<string> };
type SitemapExtensions = {
  alternates?: (url: string, links: SitemapAlternate[]) => void;
  media?: (url: string, entries: SitemapMedia[]) => void;
};

export function isSitemapAddress(value: string) {
  return /^https?:\/\/\S+$/i.test(value) && URL.canParse(value);
}

export function readSitemapAddresses(
  body: string, documentUrl: string, address: (value: string) => void, invalid: (evidence: string) => void,
  extensions: SitemapExtensions = {},
): SitemapFormat | undefined {
  const text = body.trim();
  if (text && !text.startsWith("<")) {
    for (const line of text.split(/\r\n?|\n/)) {
      const url = line.trim();
      if (url) address(url);
    }
    return "text";
  }

  const parser = new SaxesParser({ xmlns: true });
  const stack: { local: string; uri: string }[] = [];
  let format: SitemapFormat | undefined;
  let root = "", namespace = "", location = "", locationCount = 0;
  let links: SitemapAlternate[] = [];
  let media: SitemapMedia[] = [];
  let mediaEntry: SitemapMedia | undefined;
  let field: string | undefined, fieldText = "";
  const rss = extensions.media ? createMediaRss(extensions.media) : undefined;
  const mapItem = () => format === "sitemapindex" ? "sitemap" : format === "urlset" ? "url" : undefined;
  const tagMatches = (index: number, name: string, uri = namespace) => stack[index]?.local === name && stack[index]?.uri === uri;
  const readingLocation = () => {
    const item = mapItem();
    if (item) return stack.length === 3 && tagMatches(1, item) && tagMatches(2, "loc");
    return format === "rss" && stack.length === 4 && tagMatches(1, "channel") &&
      tagMatches(2, "item") && tagMatches(3, "link");
  };
  parser.on("opentag", tag => {
    stack.push(tag);
    if (stack.length === 1) {
      root = tag.local;
      namespace = tag.uri;
      if ((root === "sitemapindex" || root === "urlset") && (!namespace || namespace === sitemap)) format = root;
      else if (root === "rss" && !namespace && tag.attributes.version?.value === "2.0") format = "rss";
      else if (root === "feed" && namespace === atom) format = "atom";
    }
    if (format === "rss") rss?.open(tag, stack.length);
    const item = mapItem();
    if (item && stack.length === 2 && tagMatches(1, item)) {
      locationCount = 0;
      links = [];
      media = [];
    }
    if (readingLocation()) { location = ""; locationCount++; }
    if (format === "atom" && stack.length === 3 && tagMatches(1, "entry") && tagMatches(2, "link") &&
      (tag.attributes.rel?.value ?? "alternate") === "alternate") {
      address(tag.attributes.href?.value ?? "");
    }
    if (extensions.alternates && format === "urlset" && stack.length === 3 && tagMatches(1, "url") &&
      tagMatches(2, "link", xhtml) && tag.attributes.rel?.value.toLowerCase() === "alternate") {
      links.push({ hreflang: tag.attributes.hreflang?.value ?? "", href: tag.attributes.href?.value ?? "" });
    }
    if (extensions.media && format === "urlset" && stack.length === 3 && tagMatches(1, "url")) {
      const kind = tagMatches(2, "image", image) ? "image" : tagMatches(2, "video", video) ? "video" : undefined;
      if (kind) mediaEntry = { kind, fields: new Map(), nestedFields: new Set() };
    }
    if (mediaEntry && stack.length === 4 && (mediaEntry.kind === "image"
      ? tagMatches(3, "loc", image)
      : tag.uri === video && videoFields.has(tag.local))) {
      field = tag.local;
      fieldText = "";
    }
    if (field && stack.length === 5) mediaEntry?.nestedFields.add(field);
  });
  function readText(value: string) {
    if (readingLocation()) location += value;
    if (field && stack.length === 4) fieldText += value;
    if (format === "rss") rss?.text(value, stack.length);
  }
  parser.on("text", readText);
  parser.on("cdata", readText);
  parser.on("closetag", () => {
    if (readingLocation()) {
      address(location.trim());
      if (format === "rss") rss?.page(location.trim());
    }
    const item = mapItem();
    if (item && stack.length === 2 && tagMatches(1, item) && locationCount !== 1) invalid(item + " · loc × " + locationCount);
    if (mediaEntry && field && stack.length === 4) {
      const values = mediaEntry.fields.get(field) ?? [];
      values.push(fieldText.trim());
      mediaEntry.fields.set(field, values);
      field = undefined;
    }
    if (mediaEntry && stack.length === 3) {
      media.push(mediaEntry);
      mediaEntry = undefined;
    }
    if (format === "urlset" && stack.length === 2 && tagMatches(1, "url") && locationCount === 1) {
      extensions.alternates?.(location.trim(), links);
      if (media.length) extensions.media?.(location.trim(), media);
    }
    if (format === "rss") rss?.close(stack.length);
    stack.pop();
  });
  try { parser.write(text).close(); } catch { invalid(documentUrl); return; }
  if (format === "rss") rss?.finish();
  if (!format) invalid(root || documentUrl);
  return format;
}
