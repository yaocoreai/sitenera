import { CmsValidationError } from "../shared.ts";

const requiredAttributes = ["id", "title", "description", "link", "image_link", "price", "availability"] as const;
const attributeName = /^[a-z][a-z0-9_]{0,40}$/;

export type MerchantTemplate = Readonly<Record<string, string>>;

export function merchantTemplateStarter(): MerchantTemplate {
  return {
    id: "{{ entry.id }}",
    title: "{{ entry.fields.title | trim | truncate: 150 }}",
    description: "{{ entry.fields.description | plain_text | collapse_whitespace | truncate: 5000 }}",
    link: "{{ route.canonical }}",
    image_link: "{{ entry.fields.image | image_url }}",
    price: "{{ entry.fields.price }}",
    availability: "{{ entry.fields.availability }}",
  };
}

export function parseMerchantTemplate(value: unknown): MerchantTemplate {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CmsValidationError("Merchant template must be a JSON object.");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (!keys.length || keys.length > 40) throw new CmsValidationError("Merchant template must contain its required attributes.");
  const content: Record<string, string> = {};
  for (const key of keys) {
    if (!attributeName.test(key)) throw new CmsValidationError(`Invalid merchant attribute: ${key}`);
    const item = record[key];
    if (typeof item !== "string" || !item.trim() || item.length > 2000) {
      throw new CmsValidationError(`Merchant attribute ${key} must be a template string.`);
    }
    content[key] = item;
  }
  for (const key of requiredAttributes) {
    if (!content[key]) throw new CmsValidationError(`Merchant template requires ${key}.`);
  }
  return content;
}
