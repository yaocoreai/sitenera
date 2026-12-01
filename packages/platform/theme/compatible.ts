import { resolveThemeTemplateKey } from "./theme-files.ts";

export type ThemeCompatible = (content: Record<string, unknown>) => Record<string, unknown>;

export type ThemeCompatibleSources = {
  layout?: ThemeCompatible;
  templates: ReadonlyMap<string, ThemeCompatible>;
  sections: ReadonlyMap<string, ThemeCompatible>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function compatibleThemeContent(type: string, key: string, content: unknown, sources: ThemeCompatibleSources) {
  if (!isRecord(content)) throw new Error("Invalid theme content");
  if (type !== "layout" && type !== "template" && type !== "section") throw new Error("Invalid theme content");
  const convert = type === "layout"
    ? sources.layout
    : type === "template"
      ? sources.templates.get(resolveThemeTemplateKey(key, [...sources.templates.keys()]))
      : sources.sections.get(key);
  if (!convert) return content;
  const next = convert(content);
  return isRecord(next) ? next : content;
}

export function readCompatibleRequest(body: unknown) {
  if (!isRecord(body)) return undefined;
  const { type, key, content } = body;
  if ((type !== "layout" && type !== "template" && type !== "section") || typeof key !== "string" || key === "" || !isRecord(content)) return undefined;
  return { type, key, content };
}
