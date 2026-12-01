import { t, msg } from "@admin/common/i18n";
import type { SiteLocaleRouting } from "../../contract/locale-routing.ts";
import { publicLocalizedPath } from "../../site/lib/locale-path";

export const MERCHANT_MENU_NODE_KEY = "merchant-management";
export const MERCHANT_UPDATE_ACTION = "site.merchant.update";

const requiredAttributes = ["id", "title", "description", "link", "image_link", "price", "availability"] as const;
const attributeName = /^[a-z][a-z0-9_]{0,40}$/;

export const merchantTemplateStarter: Readonly<Record<string, string>> = {
  id: "{{ entry.id }}",
  title: "{{ entry.fields.title | trim | truncate: 150 }}",
  description: "{{ entry.fields.description | plain_text | collapse_whitespace | truncate: 5000 }}",
  link: "{{ route.canonical }}",
  image_link: "{{ entry.fields.image | image_url }}",
  price: "{{ entry.fields.price }}",
  availability: "{{ entry.fields.availability }}",
};

export const merchantBuiltinVariableGroups = [
  { label: "Entry", variables: ["entry.id"] },
  { label: "Parent entry", variables: ["parentEntry.id"] },
  { label: "Module", variables: ["module.key", "module.name"] },
  { label: "Site", variables: ["site.defaultCurrency"] },
  { label: msg("Route"), variables: ["route.canonical"] },
] as const;

export const merchantTemplateExamples = [
  {
    key: "product-fields",
    label: msg("Product fields"),
    content: merchantTemplateStarter,
  },
  {
    key: "fixed-price",
    label: msg("Fixed price"),
    content: {
      id: "{{ entry.id }}",
      title: "{{ entry.fields.title | trim | truncate: 150 }}",
      description: "{{ entry.fields.description | plain_text | collapse_whitespace | truncate: 5000 }}",
      link: "{{ route.canonical }}",
      image_link: "{{ entry.fields.image | image_url }}",
      price: "12.00",
      availability: "in_stock",
    },
  },
  {
    key: "grouped-products",
    label: msg("Grouped products"),
    content: {
      ...merchantTemplateStarter,
      item_group_id: "{{ entry.fields.item_group_id }}",
    },
  },
] as const;

export function stringifyMerchantTemplate(value: unknown) {
  return JSON.stringify(value, null, 2);
}

export function parseMerchantTemplateText(value: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(msg("Merchant template must be a JSON object."));
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(msg("Merchant template must be a JSON object."));
  }
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record);
  if (!keys.length || keys.length > 40) throw new Error(msg("Merchant template must contain its required attributes."));
  const content: Record<string, string> = {};
  for (const key of keys) {
    if (!attributeName.test(key)) throw new Error(t("Invalid merchant attribute: {key}", { key }));
    const item = record[key];
    if (typeof item !== "string" || !item.trim() || item.length > 2000) {
      throw new Error(t("Merchant attribute {key} must be a template string.", { key }));
    }
    content[key] = item;
  }
  for (const key of requiredAttributes) {
    if (!content[key]) throw new Error(t("Merchant template requires {key}.", { key }));
  }
  return content;
}

export function merchantLocales(
  site: Readonly<{ defaultLocale: string; supportedLocales: readonly string[]; localeRouting: SiteLocaleRouting }>,
  domain: Readonly<{ defaultLocale?: string | null }> | undefined,
) {
  if (!domain) return [];
  if (site.localeRouting === "host") {
    const language = (domain.defaultLocale || site.defaultLocale).trim().toLowerCase();
    return language ? [language] : [];
  }
  return site.supportedLocales.map((locale) => locale.toLowerCase());
}

export function merchantFeedHref(
  host: string,
  pagePath: string,
  locale: string,
  domain: Readonly<{ defaultLocale?: string | null }>,
  site: Readonly<{ defaultLocale: string; supportedLocales: readonly string[]; localeRouting?: SiteLocaleRouting }>,
) {
  const path = publicLocalizedPath(pagePath, locale, domain, site);
  return `https://${host}${path}`;
}

const merchantErrorPatterns = [
  [/^Invalid merchant attribute: (.+)$/, "Invalid merchant attribute: {key}"],
  [/^Merchant attribute (\S+) must be a template string\.$/, "Merchant attribute {key} must be a template string."],
  [/^Merchant template requires ([a-z][a-z0-9_]{0,40})\.$/, "Merchant template requires {key}."],
] as const;

export function toErrorMessage(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : fallback;
  for (const [pattern, id] of merchantErrorPatterns) {
    const key = pattern.exec(message)?.[1];
    if (key) return t(id, { key });
  }
  return t(message);
}
