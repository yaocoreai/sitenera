import { HttpError } from "@admin/api/http/error";
import { t, msg } from "@admin/common/i18n";
import { translationApi, type TranslationValue } from "@admin/api/modules/translation";
import { layoutDetailBase, pageDetailBase, templateDetailBase } from "./detail-translation";
import { readCmsTranslationParts, readPublishedCmsDocument } from "./translation-envelope";

export type PageOverrideSection = {
  id: string;
  key: string;
  settings?: Record<string, unknown>;
  settingBinds?: Record<string, string>;
  messages?: Record<string, string>;
};

export function readThemeTranslation(key: string, locale: string) {
  return translationApi.read(key, locale).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 404) return undefined;
    throw error;
  });
}

export function readLayoutTranslation(siteId: string, themeId: string, locale: string) {
  return readThemeTranslation(layoutDetailBase(siteId, themeId), locale);
}

export function readTemplateTranslation(siteId: string, themeId: string, templateId: string, locale: string) {
  return readThemeTranslation(templateDetailBase(siteId, themeId, templateId), locale);
}

export function readPageTranslation(siteId: string, moduleId: string, entryId: string, locale: string) {
  return readThemeTranslation(pageDetailBase(siteId, moduleId, entryId), locale);
}

export function translationContent(value: unknown) {
  const published = publishedContentDocument(value);
  if (published) return published;
  if (!isRecord(value) || (value.status === "published" && Object.hasOwn(value, "document"))) return undefined;
  const slots = isRecord(value.slots) ? value.slots : undefined;
  const settings = isRecord(value.settings) ? value.settings : undefined;
  const messages = isRecord(value.messages) ? value.messages : undefined;
  const settingBinds = isRecord(value.settingBinds) ? value.settingBinds : undefined;
  if (!slots && !settings && !messages) return undefined;
  return {
    ...(settings ? { settings } : {}),
    ...(settingBinds ? { settingBinds: settingBinds as Record<string, string> } : {}),
    ...(messages ? { messages: messages as Record<string, string> } : {}),
    ...(slots ? { slots } : {}),
  };
}

export function publishedContentDocument(value: unknown) {
  const published = readPublishedCmsDocument(value);
  const document = published?.document;
  if (!document || typeof document !== "object" || Array.isArray(document)) return undefined;
  const record = document as { slots?: unknown };
  if (!record.slots || typeof record.slots !== "object" || Array.isArray(record.slots)) return undefined;
  return document as {
    settings?: Record<string, unknown>;
    settingBinds?: Record<string, string>;
    messages?: Record<string, string>;
    slots: Record<string, PageOverrideSection[]>;
  };
}

export function pageOverrideSlots(value: unknown) {
  const published = readPublishedCmsDocument(value);
  const publishedSlots = published && published.document && typeof published.document === "object" && !Array.isArray(published.document)
    ? (published.document as { slots?: unknown }).slots
    : undefined;
  const slots = publishedSlots ?? readCmsTranslationParts(value).override?.slots;
  if (!slots || typeof slots !== "object" || Array.isArray(slots)) return undefined;
  const result: Record<string, PageOverrideSection[]> = {};
  for (const [slot, list] of Object.entries(slots)) {
    if (!Array.isArray(list)) continue;
    result[slot] = list.flatMap((section) => {
      if (!section || typeof section !== "object" || Array.isArray(section)) return [];
      const record = section as PageOverrideSection;
      if (typeof record.id !== "string" || typeof record.key !== "string") return [];
      return [record];
    });
  }
  return result;
}

export async function savePageSlotOverride(input: Readonly<{
  siteId: string;
  moduleId: string;
  entryId: string;
  locale: string;
  slots: Readonly<Record<string, readonly PageOverrideSection[]>>;
  knownKeys: ReadonlySet<string>;
}>) {
  for (const [slot, sections] of Object.entries(input.slots)) {
    const ids = new Set<string>();
    for (const section of sections) {
      if (!input.knownKeys.has(section.key)) throw new Error(t("Unknown section: {key}", { key: section.key }));
      if (ids.has(section.id)) throw new Error(t("Duplicate section id in {slot}", { slot }));
      ids.add(section.id);
    }
  }
  const key = pageDetailBase(input.siteId, input.moduleId, input.entryId);
  const current = await readThemeTranslation(key, input.locale);
  const existing = translationContent(current?.value);
  const saved = await translationApi.update({
    key,
    locale: input.locale,
    ...(current ? { expectedRevision: current.revision } : {}),
    value: {
      ...(existing?.settings ? { settings: existing.settings } : {}),
      ...(existing?.settingBinds ? { settingBinds: existing.settingBinds } : {}),
      ...(existing?.messages ? { messages: existing.messages } : {}),
      slots: input.slots,
    } as unknown as TranslationValue,
  });
  return saved.revision;
}

export async function saveReviewedThemeDocument(input: Readonly<{
  key: string;
  locale: string;
  document: unknown;
}>) {
  const current = await readThemeTranslation(input.key, input.locale);
  const existing = translationContent(current?.value);
  const document = isRecord(input.document) ? { ...input.document } : undefined;
  if (!document) throw new Error(msg("Translation document must be an object"));
  if (!Object.hasOwn(document, "messages") && existing?.messages) document.messages = existing.messages;
  await translationApi.update({
    key: input.key,
    locale: input.locale,
    ...(current ? { expectedRevision: current.revision } : {}),
    value: document as TranslationValue,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
