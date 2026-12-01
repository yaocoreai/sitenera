import type { Node, productJsonLd } from "./product-json-ld.ts";

type Graph = Pick<ReturnType<typeof productJsonLd>["graphs"][number], "values" | "resolve">;

const lengths = new Set([8, 12, 13, 14]);
const fieldLengths = new Map([["gtin8", 8], ["gtin12", 12], ["gtin13", 13], ["gtin14", 14]]);
const fields = ["gtin", ...fieldLengths.keys(), "hasGS1DigitalLink"];

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function digitalLinkNumber(value: string) {
  if (!URL.canParse(value)) return "";
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return "";
  const matches = [...url.pathname.matchAll(/(?:^|\/)01\/(\d{14})(?=\/|$)/g)];
  return matches.length === 1 ? matches[0]![1]! : "";
}

function hasCheckDigit(digits: string) {
  let sum = 0;
  for (let i = digits.length - 1, weight = 1; i >= 0; i--, weight = 4 - weight) {
    sum += Number(digits[i]) * weight;
  }
  return sum % 10 === 0;
}

export function productGtins(product: Node, graph: Graph) {
  const identifiers = new Set<string>();
  const issues = new Set<string>();
  for (const field of fields) {
    for (const entry of graph.values(product[field])) {
      const value = text(entry) || text(graph.resolve(entry)?.["@id"]);
      const expected = fieldLengths.get(field);
      const useLink = field === "hasGS1DigitalLink" || (field === "gtin" && /^https?:/i.test(value));
      const digits = useLink ? digitalLinkNumber(value) : value;
      if (useLink && !digits) issues.add(field + " has no verifiable uncompressed GS1 Digital Link GTIN");
      else if (expected !== undefined && (!/^\d+$/.test(digits) || digits.length !== expected)) {
        issues.add(field + " must contain exactly " + expected + " digits");
      } else if (!/^\d+$/.test(digits) || !lengths.has(digits.length)) {
        issues.add(field + " must contain 8, 12, 13 or 14 digits or a GS1 Digital Link GTIN");
      } else if (!hasCheckDigit(digits)) issues.add(field + " has an invalid GS1 check digit");
      else identifiers.add("gtin:" + digits.padStart(14, "0"));
    }
  }
  return { identifiers, issues: [...issues] };
}
