import type { JsonValue } from "@platform/schema/index.ts";

export class TranslationShapeError extends Error {
  constructor(message = "Translation result changed the JSON shape") {
    super(message);
    this.name = "TranslationShapeError";
  }
}

export const translationLiteralError = "Translation changed a placeholder, link or technical measurement";

export class TranslationLiteralError extends TranslationShapeError {
  constructor() {
    super(translationLiteralError);
    this.name = "TranslationLiteralError";
  }
}

const literalFragment = /\{\{\s*[\w.-]+\s*\}\}|\$?\{[\w.-]+\}|\]\(<?[^\s)>]+>?\)|(?:https?:\/\/|mailto:|tel:)[^\s<>"'\uff09\u3002\uff0c\u3001\uff01\uff1f]+/u;
const htmlLinkAttribute = /\b(?<attribute>[Hh][Rr][Ee][Ff]|[Ss][Rr][Cc])\s*=\s*(?:"(?<double>[^"]*)"|'(?<single>[^']*)')/u;
const numericValue = /[+−-]?\d+(?:[.,]\d+)?/u;
const rangeSeparator = /\s*(?:[–—~\uff5e\u81f3\u5230-]|\bto\b)\s*/u;
const compoundSeparator = /\s*[*×xX±/]\s*/u;
const technicalUnit = /(?:°\s*[CF]|℃|℉|kPa|MPa|kHz|MHz|GHz|mm|cm|km|kg|gsm|mL|mA|mV|[uµμ]m|[%％]|g\s*\/\s*(?:\d+(?:[.,]\d+)?\s*)?(?:mm|cm|m)|N(?:\s*\/\s*(?:\d+(?:[.,]\d+)?\s*)?(?:mm|cm|m))?)(?![A-Za-z])/u;
const measurement = `(?<compound>(?:${numericValue.source}${compoundSeparator.source})*)(?<start>${numericValue.source})(?:${rangeSeparator.source}(?<end>${numericValue.source}))?\\s*(?<unit>${technicalUnit.source})`;
const protectedPattern = new RegExp(`${htmlLinkAttribute.source}|${literalFragment.source}|${measurement}`, "gu");

export function protectTranslationLiterals(source: string) {
  let prefix = "literal";
  while (source.includes("{{" + prefix)) prefix += "_";
  const literals: string[] = [];
  const text = source.replace(protectedPattern, value => {
    literals.push(value);
    return "{{" + prefix + literals.length + "}}";
  });
  return {
    text,
    restore(value: string) {
      const translated = value.replace(/\{\{([a-z_]+)(\d+)\}\}/g, (token, name: string, index: string) =>
        name === prefix ? literals[Number(index) - 1] ?? token : token);
      return alignTranslation(source, translated) as string;
    },
  };
}

function protectedFragments(text: string) {
  const tokens: string[] = [];
  for (const match of text.matchAll(protectedPattern)) {
    const { compound, start, end, unit, attribute, double, single } = match.groups ?? {};
    if (attribute) {
      tokens.push(attribute.toLowerCase() + "=" + (double ?? single));
      continue;
    }
    if (start && unit) {
      const numbers = end ? [start, end] : [start];
      const range = numbers.map(value => value.replace(",", ".").replace("−", "-")).join("..");
      const prefix = compound?.replace(/\s+/g, "").replace(/[xX*]/g, "×").replace(/,/g, ".").replace(/−/g, "-") ?? "";
      tokens.push(prefix + range + unit.normalize("NFKC").replace("μm", "um").replace(/\s+/g, "").replace(/,/g, "."));
    } else {
      const literal = match[0];
      tokens.push(/^(?:https?|mailto|tel):/.test(literal) ? literal.replace(/[.,;:!?)]+$/, "") : literal);
    }
  }
  return tokens.sort();
}

export function alignTranslation(source: JsonValue, translated: JsonValue): JsonValue {
  return alignDocument(source, translated, alignText);
}

export function protectTranslationDocument(source: JsonValue) {
  const protections = new Map<string, ReturnType<typeof protectTranslationLiterals>>();
  function mask(value: JsonValue): JsonValue {
    if (typeof value === "string") {
      const protection = protectTranslationLiterals(value);
      if (protection.text !== value) protections.set(value, protection);
      return protection.text;
    }
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(mask);
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mask(item)]));
  }
  const value = mask(source);
  if (!protections.size) return undefined;
  return {
    value,
    restore(translated: JsonValue) {
      return alignDocument(source, translated, (text, result) => {
        const protection = protections.get(text);
        if (!protection) return alignText(text, result);
        return protection.restore(alignText(protection.text, result));
      });
    },
  };
}

function alignDocument(source: JsonValue, translated: JsonValue, align: typeof alignText): JsonValue {
  const aligned = alignNode(source, translated, align);
  if (!sameTranslationShape(source, translated) && JSON.stringify(aligned) === JSON.stringify(source)) {
    throw new TranslationShapeError();
  }
  return aligned;
}

function alignText(source: string, translated: unknown): string {
  if (typeof translated !== "string") throw new TranslationShapeError();
  if (Boolean(source.trim()) !== Boolean(translated.trim())) {
    throw new TranslationShapeError("Translation changed whether a text field is empty");
  }
  if (!source.trim()) return source;
  const expected = protectedFragments(source);
  const actual = protectedFragments(translated);
  if (expected.length !== actual.length || expected.some((part, index) => part !== actual[index])) {
    throw new TranslationLiteralError();
  }
  return translated;
}

function alignNode(source: JsonValue, translated: unknown, align: typeof alignText): JsonValue {
  if (typeof source === "string") return align(source, translated);
  if (source === null || typeof source !== "object") {
    if (!Object.is(source, translated)) throw new TranslationShapeError();
    return source;
  }
  if (Array.isArray(source)) {
    if (!Array.isArray(translated)) throw new TranslationShapeError();
    return source.map((item, index) => index < translated.length ? alignNode(item, translated[index], align) : item);
  }
  if (translated === null || typeof translated !== "object" || Array.isArray(translated)) throw new TranslationShapeError();
  const record = translated as Record<string, unknown>;
  const sourceRecord = source as Readonly<Record<string, JsonValue>>;
  return Object.fromEntries(Object.entries(sourceRecord).map(([key, value]) => [
    key, Object.hasOwn(record, key) ? alignNode(value, record[key], align) : value,
  ]));
}

export function sameTranslationShape(source: unknown, translated: unknown): boolean {
  if (typeof source === "string") return typeof translated === "string";
  if (source === null || typeof source !== "object") return Object.is(source, translated);
  if (Array.isArray(source)) {
    if (!Array.isArray(translated) || source.length !== translated.length) return false;
    return source.every((item, index) => sameTranslationShape(item, translated[index] as JsonValue));
  }
  if (translated === null || typeof translated !== "object" || Array.isArray(translated)) return false;
  const sourceKeys = Object.keys(source).sort();
  const translatedKeys = Object.keys(translated).sort();
  const sourceRecord = source as Readonly<Record<string, unknown>>;
  const translatedRecord = translated as Readonly<Record<string, unknown>>;
  if (sourceKeys.length !== translatedKeys.length) return false;
  return sourceKeys.every((key, index) => {
    if (key !== translatedKeys[index]) return false;
    return sameTranslationShape(sourceRecord[key], translatedRecord[key]);
  });
}
