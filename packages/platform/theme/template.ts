const templateAssetBuckets = ["file", "image", "audio", "video", "link"] as const;
type TemplateAssetBucket = (typeof templateAssetBuckets)[number];
const assetDeliveries = ["file", "embed"] as const;

type TemplateFilter = Readonly<{ name: string; arguments: readonly string[] }>;

const expressionPattern = /\{\{\s*([^{}]+?)\s*\}\}/g;
const pathPattern = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]+)*$/;
const seoFilterNames = [
  "default", "required", "trim", "plain_text", "collapse_whitespace", "truncate", "join", "unique", "compact",
  "keywords", "append_site_title", "absolute_url", "image_url", "image_width", "image_height", "image_type", "image_alt",
  "media_thumbnail_url", "media_duration", "media_upload_date", "media_content_url", "media_embed_url",
  "iso_date", "price_amount", "price_currency", "fragment",
] as const;
type SeoFilterName = (typeof seoFilterNames)[number];
type SeoFilter = (value: unknown, args: readonly unknown[], origin: string, context: object) => unknown;
const filterNames = new Set<string>(seoFilterNames);

export class TemplateSyntaxError extends Error {
  override readonly name = "TemplateSyntaxError";
}

export class TemplateValueError extends Error {
  override readonly name = "TemplateValueError";
}

export function appendSiteTitle(title: string, site: string) {
  const page = title.trim();
  const brand = site.trim();
  if (!brand || page === brand) return page;
  if (!page) return brand;
  if (page.endsWith(` | ${brand}`) || page.endsWith(` - ${brand}`) || page.endsWith(`: ${brand}`)) return page;
  return `${page} | ${brand}`;
}

export function formatKeywords(...values: readonly unknown[]) {
  return [...new Set(values.flatMap((item) => Array.isArray(item) ? item.map(stringify) : stringify(item).split(/[,\uff0c;\uff1b]/)).map((item) => item.trim()).filter(Boolean))].join(", ");
}

export function renderSeoTemplateValue(
  value: unknown,
  context: object,
  origin: string,
  preserveEmpty?: (node: Record<string, unknown>, key: string) => boolean,
): unknown {
  if (Array.isArray(value)) return value.map((item) => renderSeoTemplateValue(item, context, origin, preserveEmpty)).filter((item) => item !== undefined);
  if (isRecord(value)) {
    const entries = Object.entries(value).map(([key, item]) => [key, renderSeoTemplateValue(item, context, origin, preserveEmpty)] as const);
    const rendered = Object.fromEntries(entries);
    for (const [key, item] of entries) {
      if (isEmpty(item) && !preserveEmpty?.(rendered, key)) delete rendered[key];
    }
    return rendered;
  }
  if (typeof value !== "string") return value;
  const matches = [...value.matchAll(expressionPattern)];
  if (matches.length === 1 && matches[0]?.[0].length === value.length) return evaluate(matches[0][1] ?? "", context, origin);
  return value.replace(expressionPattern, (_match, expression: string) => stringify(evaluate(expression, context, origin))).trim();
}

export function resolveTemplateExpressionValue(source: string, context: object, origin: string, readValue?: (path: string) => unknown): unknown {
  const trimmed = source.trim();
  const matches = [...trimmed.matchAll(expressionPattern)];
  if (matches.length !== 1 || matches[0]?.[0].length !== trimmed.length) {
    throw new TemplateSyntaxError("Setting binding must contain one complete template expression");
  }
  return evaluate(matches[0][1] ?? "", context, origin, readValue);
}

function evaluate(source: string, context: object, origin: string, readValue = (path: string) => readTemplatePath(context, path)): unknown {
  const segments = split(source, "|").map((item) => item.trim());
  const path = segments.shift() ?? "";
  if (!pathPattern.test(path)) throw new TemplateSyntaxError(`Invalid SEO template path: ${path}`);
  const filters = segments.map((segment): TemplateFilter => {
    const [namePart, argumentPart] = splitOnce(segment, ":");
    const name = namePart.trim();
    if (!filterNames.has(name)) throw new TemplateSyntaxError(`Unknown SEO template filter: ${name}`);
    const filter = {
      name,
      arguments: argumentPart === undefined ? [] : split(argumentPart, ",").map((item) => item.trim()).filter(Boolean),
    };
    for (const argument of filter.arguments) readArgument(argument, readValue);
    return filter;
  });
  let value = readValue(path);
  for (const filter of filters) {
    const args = filter.arguments.map((argument) => readArgument(argument, readValue));
    value = applyFilter(filter.name, value, args, origin, context);
  }
  return value;
}

const seoFilters = {
  default: (value, args) => [value, ...args].find((item) => !isEmpty(item)),
  required(value, args) {
    if (isEmpty(value)) throw new TemplateValueError(`Required SEO template value is missing: ${stringify(args[0]) || "value"}`);
    return value;
  },
  trim: (value) => stringify(value).trim(),
  plain_text: (value) => stringify(value).replace(/<[^>]*>/g, " ").replace(/[#*_~`>[\]()!-]/g, " "),
  collapse_whitespace: (value) => stringify(value).replace(/\s+/g, " ").trim(),
  truncate: (value, args) => Array.from(stringify(value)).slice(0, positiveInteger(args[0], 160)).join("").trim(),
  join: (value, args) => Array.isArray(value) ? value.map(stringify).filter(Boolean).join(stringify(args[0]) || ", ") : value,
  unique: (value) => Array.isArray(value) ? [...new Set(value.map(stringify).filter(Boolean))] : value,
  compact: (value) => Array.isArray(value) ? value.filter((item) => !isEmpty(item)) : value,
  keywords: (value, args) => formatKeywords(value, ...args),
  append_site_title: (value, args) => appendSiteTitle(stringify(value), stringify(args[0])),
  absolute_url: (value, _args, origin) => absoluteUrl(stringify(value), origin),
  image_url: (value, _args, origin, context) => {
    const asset = imageValue(value, context);
    return absoluteUrl(readNestedString(asset, ["delivery", "url"]) ?? readNestedString(asset, ["url"]) ?? stringify(asset), origin);
  },
  image_width: (value, _args, _origin, context) => readNestedNumber(imageValue(value, context), ["width"]),
  image_height: (value, _args, _origin, context) => readNestedNumber(imageValue(value, context), ["height"]),
  image_type: (value, _args, _origin, context) => {
    const asset = imageValue(value, context);
    return readNestedString(asset, ["contentType"]) ?? readNestedString(asset, ["type"]);
  },
  image_alt: (value, _args, _origin, context) => readNestedString(imageValue(value, context), ["alt"]),
  media_thumbnail_url: (value, _args, origin, context) => absoluteUrl(readNestedString(imageValue(value, context), ["poster", "url"]) ?? "", origin),
  media_duration: (value, _args, _origin, context) => readNestedNumber(imageValue(value, context), ["duration"]),
  media_upload_date: (value, _args, _origin, context) => readNestedString(imageValue(value, context), ["publishedAt"]),
  media_content_url: (value, _args, origin, context) => deliveryUrl(imageValue(value, context), "file", origin),
  media_embed_url: (value, _args, origin, context) => deliveryUrl(imageValue(value, context), "embed", origin),
  iso_date(value) {
    const text = stringify(value);
    return text && !Number.isNaN(Date.parse(text)) ? text : undefined;
  },
  price_amount: (value) => priceAmountText(value),
  price_currency: (_value, _args, _origin, context) => siteDefaultCurrency(context),
  fragment(value, args, origin) {
    const url = absoluteUrl(stringify(value), origin);
    if (!url) return undefined;
    const parsed = new URL(url);
    parsed.hash = stringify(args[0]).replace(/^#/, "");
    return parsed.toString();
  },
} satisfies Record<SeoFilterName, SeoFilter>;

function applyFilter(name: string, value: unknown, args: readonly unknown[], origin: string, context: object): unknown {
  const filter = seoFilters[name as SeoFilterName];
  if (!filter) throw new TemplateSyntaxError(`Unknown SEO template filter: ${name}`);
  return filter(value, args, origin, context);
}

const templateAssetBucketSet = new Set<string>(templateAssetBuckets);

function templateAssetBucket(reference: string): TemplateAssetBucket | undefined {
  if (!reference.startsWith("asset.")) return undefined;
  const kind = reference.slice("asset.".length);
  return templateAssetBucketSet.has(kind) ? kind as TemplateAssetBucket : undefined;
}

function deliveryUrl(asset: unknown, kind: (typeof assetDeliveries)[number], origin: string) {
  const delivery = readNestedString(asset, ["delivery", "type"]);
  return typeof delivery === "string" && (assetDeliveries as readonly string[]).includes(delivery) && delivery === kind
    ? absoluteUrl(readNestedString(asset, ["delivery", "url"]) ?? "", origin)
    : undefined;
}

function imageValue(value: unknown, context: object) {
  const record = isRecord(value) ? value : undefined;
  const reference = typeof record?.reference === "string" ? record.reference : "";
  const id = typeof record?.id === "string" ? record.id : "";
  const kind = templateAssetBucket(reference);
  if (!kind || !id) return value;
  const source = isRecord(context) ? context : undefined;
  const refs = isRecord(source?.refs) ? source.refs : undefined;
  const asset = isRecord(refs?.asset) ? refs.asset : undefined;
  const list = asset && Array.isArray(asset[kind]) ? asset[kind] : [];
  return list.find((item) => isRecord(item) && item.id === id) ?? value;
}

function priceAmountText(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const text = Object.is(value, -0) ? "0" : value.toString();
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) return undefined;
  const fraction = match[3]?.length ?? 0;
  const exponent = match[4] ? Number(match[4]) : 0;
  if (Math.max(0, fraction - exponent) > 2) return undefined;
  return value.toFixed(2);
}

function siteDefaultCurrency(context: object): string | undefined {
  if (!isRecord(context)) return undefined;
  const site = context.site;
  if (!isRecord(site) || typeof site.defaultCurrency !== "string") return undefined;
  const code = site.defaultCurrency.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : undefined;
}

function readArgument(value: string, readValue: (path: string) => unknown): unknown {
  const quoted = value.match(/^(['"])(.*)\1$/);
  if (quoted) return quoted[2];
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (value === "true" || value === "false") return value === "true";
  if (value === "null") return null;
  if (!pathPattern.test(value)) throw new TemplateSyntaxError(`Invalid SEO template argument: ${value}`);
  return readValue(value);
}

function split(value: string, separator: string) {
  const output: string[] = [];
  let quote = "";
  let current = "";
  for (const character of value) {
    if ((character === "\"" || character === "'") && (!quote || quote === character)) quote = quote ? "" : character;
    if (character === separator && !quote) {
      output.push(current);
      current = "";
    } else current += character;
  }
  output.push(current);
  return output;
}

function splitOnce(value: string, separator: string): [string, string?] {
  const parts = split(value, separator);
  const first = parts.shift() ?? "";
  return [first, parts.length ? parts.join(separator) : undefined];
}

export function readTemplatePath(context: unknown, path: string) {
  return path.split(".").reduce<unknown>((item, key) => {
    if (isRecord(item)) return Object.hasOwn(item, key) ? item[key] : undefined;
    if (Array.isArray(item)) return item.find((candidate) => isRecord(candidate) && Object.hasOwn(candidate, "id") && candidate.id === key);
    return undefined;
  }, context);
}

function readNestedString(value: unknown, path: readonly string[]) {
  const result = path.reduce<unknown>((item, key) => isRecord(item) ? item[key] : undefined, value);
  return typeof result === "string" && result ? result : undefined;
}

function readNestedNumber(value: unknown, path: readonly string[]) {
  const result = path.reduce<unknown>((item, key) => isRecord(item) ? item[key] : undefined, value);
  if (typeof result === "number" && Number.isFinite(result)) return result;
  if (typeof result === "string" && /^\d+$/.test(result)) return Number(result);
  return undefined;
}

function absoluteUrl(value: string, origin: string) {
  if (!value) return undefined;
  try {
    const url = new URL(value, origin);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function stringify(value: unknown) {
  if (value === undefined || value === null) return "";
  if (typeof value === "object") return "";
  return String(value);
}

function positiveInteger(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0) || (isRecord(value) && Object.keys(value).length === 0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
