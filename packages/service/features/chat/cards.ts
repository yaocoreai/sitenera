import { joinRoutePath, readEntryLinkTarget, readNavigableAssetHref } from "../cms/service.ts";
import { isCmsLinkStored } from "@service/features/cms/contract/link.ts";
import { cmsModuleKindHasPages } from "@service/features/cms/contract/module-kind.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { isChatAssetType, resolveChatAssets, type ChatAssetType } from "./asset.ts";

export const chatMessageTypes = ["text", "image", "file", "link", "rich", "social", "choice", "form"] as const;
export type ChatMessageType = (typeof chatMessageTypes)[number];
export const chatSocialKinds = ["line", "facebook", "instagram", "webchat", "whatsapp"] as const;
export type ChatSocialKind = (typeof chatSocialKinds)[number];
export const chatFieldTypes = ["text", "textarea", "select"] as const;
export type ChatFieldType = (typeof chatFieldTypes)[number];

/** Platform text columns stop at 16383. This holds 12 fields of 12 options, and 12 submitted values. */
export const chatStoredJsonLimit = 16_383;

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export type ChatChoiceOption = Readonly<{ label: string }>;
export type ChatFormField = Readonly<{
  label: string;
  type: ChatFieldType;
  placeholder?: string;
  options: readonly ChatChoiceOption[];
}>;
export type ChatLink = Readonly<{ reference: string; id: string; target: "_self" | "_blank" }>;
export type ChatAssetSource = { readonly kind: "asset"; readonly assetId: string };
export type ChatSocialReach =
  | { readonly type: "line"; readonly lineId: string; readonly link: ChatLink }
  | { readonly type: "facebook"; readonly link: ChatLink }
  | { readonly type: "instagram"; readonly username: string; readonly link: ChatLink }
  | { readonly type: "webchat"; readonly text: string }
  | { readonly type: "whatsapp"; readonly phone: string; readonly text: string };
export type ChatPublicReach =
  | { readonly type: "link"; readonly url: string; readonly target: "_self" | "_blank"; readonly detail: string; readonly text?: string }
  | { readonly type: "method"; readonly text: string };

export type ChatMessageContent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly image: string; readonly link?: ChatLink }
  | { readonly type: "file"; readonly image: string; readonly source: ChatAssetSource; readonly label: string }
  | { readonly type: "link"; readonly assetId: string; readonly description: string; readonly link: ChatLink }
  | { readonly type: "rich"; readonly assetId: string; readonly title: string; readonly description: string; readonly link: ChatLink }
  | { readonly type: "social"; readonly kind: ChatSocialKind; readonly assetId: string; readonly title: string; readonly description: string; readonly reach: ChatSocialReach }
  | { readonly type: "choice"; readonly text: string; readonly prompt?: string; readonly selection?: "multiple"; readonly submit?: string; readonly options: readonly ChatChoiceOption[] }
  | { readonly type: "form"; readonly text: string; readonly prompt?: string; readonly submit?: string; readonly fields: readonly ChatFormField[] };

export type ChatPublicMessage =
  | { readonly id: string; readonly type: "text"; readonly text: string }
  | { readonly id: string; readonly type: "image"; readonly image: string; readonly alt: string; readonly url?: string }
  | { readonly id: string; readonly type: "file"; readonly image: string; readonly alt: string; readonly source: { readonly kind: "url"; readonly url: string }; readonly label: string; readonly assetType: ChatAssetType }
  | { readonly id: string; readonly type: "link"; readonly url: string; readonly target: "_self" | "_blank"; readonly assetId: string; readonly alt: string; readonly description: string }
  | { readonly id: string; readonly type: "rich"; readonly assetId: string; readonly title: string; readonly description: string; readonly url: string; readonly target: "_self" | "_blank"; readonly alt: string }
  | { readonly id: string; readonly type: "social"; readonly kind: ChatSocialKind; readonly assetId: string; readonly alt: string; readonly title: string; readonly description: string; readonly reach: ChatPublicReach }
  | { readonly id: string; readonly type: "choice"; readonly text: string; readonly prompt?: string; readonly selection?: "multiple"; readonly submit?: string; readonly options: readonly ChatChoiceOption[]; readonly selected?: string | readonly string[]; readonly closed?: boolean }
  | { readonly id: string; readonly type: "form"; readonly text: string; readonly prompt?: string; readonly submit?: string; readonly fields: readonly ChatFormField[]; readonly submitted?: boolean; readonly answers?: readonly { readonly label: string; readonly value: string }[]; readonly closed?: boolean };

export type ChatSubmissionKind = "choice" | "form";
export type ChatSubmissionPayload =
  | { readonly kind: "choice"; readonly value: string; readonly label: string }
  | { readonly kind: "choice"; readonly labels: readonly string[] }
  | { readonly kind: "form"; readonly fields: readonly { readonly label: string; readonly value: string }[] };

export function isChatMessageType(value: string): value is ChatMessageType {
  return (chatMessageTypes as readonly string[]).includes(value);
}

export function isMessageId(value: string) {
  return uuidPattern.test(value);
}

export function normalizeCardContent<T extends ChatMessageType>(type: T, value: unknown): Extract<ChatMessageContent, { type: T }> | undefined;
export function normalizeCardContent(type: string, value: unknown): ChatMessageContent | undefined;
export function normalizeCardContent(type: string, value: unknown): ChatMessageContent | undefined {
  if (!isChatMessageType(type) || !value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (type === "text") {
    const text = longText(row.text, 4_000);
    return text ? { type, text } : undefined;
  }
  if (type === "image") {
    const image = uuid(row.image);
    if (!image) return undefined;
    if (row.link === undefined || row.link === null) return { type, image };
    const link = linkOf(row.link);
    return link ? { type, image, link } : undefined;
  }
  if (type === "file") {
    const image = uuid(row.image);
    const source = sourceOf(row.source);
    const label = textOrEmpty(row.label, 500);
    return image && source && label !== undefined ? { type, image, source, label } : undefined;
  }
  if (type === "link") {
    const assetId = uuid(row.assetId);
    const description = longText(row.description, 500);
    const link = linkOf(row.link);
    return assetId && description && link ? { type, assetId, description, link } : undefined;
  }
  if (type === "rich") {
    const assetId = uuid(row.assetId);
    const title = longText(row.title, 120);
    const description = longText(row.description, 500);
    const link = linkOf(row.link);
    return assetId && title && description && link ? { type, assetId, title, description, link } : undefined;
  }
  if (type === "social") {
    const kind = socialKind(row.kind);
    const assetId = uuid(row.assetId);
    const title = labelOf(row.title);
    const description = longText(row.description, 500);
    const reach = kind ? reachOf(kind, row.reach) : undefined;
    if (!kind || !assetId || !title || !description || !reach) return undefined;
    return { type, kind, assetId, title, description, reach };
  }
  if (type === "choice") {
    const text = longText(row.text, 2_000);
    const prompt = optionalPrompt(row.prompt);
    const options = optionsOf(row.options);
    const selection = selectionOf(row.selection);
    const submit = optionalLabel(row.submit, 80);
    if (!text || prompt === null || selection === null || submit === null || !options?.length) return undefined;
    return { type, text, ...(prompt ? { prompt } : {}), ...(selection ? { selection } : {}), ...(submit ? { submit } : {}), options };
  }
  const text = longText(row.text, 2_000);
  const prompt = optionalPrompt(row.prompt);
  const submit = optionalLabel(row.submit, 80);
  const fields = fieldsOf(row.fields);
  if (!text || prompt === null || submit === null || !fields?.length) return undefined;
  return { type: "form", text, ...(prompt ? { prompt } : {}), ...(submit ? { submit } : {}), fields };
}

export async function presentCard(
  database: Database,
  siteId: string,
  id: string,
  type: ChatMessageType,
  content: ChatMessageContent,
  publicStorageBase?: string,
): Promise<ChatPublicMessage | undefined> {
  if (content.type !== type || !isMessageId(id)) return undefined;
  if (content.type === "text") return { id, type: content.type, text: content.text };
  if (content.type === "image") {
    const cover = await resolveAsset(database, siteId, content.image, publicStorageBase);
    if (!cover || cover.assetType !== "image") return undefined;
    if (!content.link) return { id, type: "image", image: cover.url, alt: cover.alt };
    const href = await resolveChatHref(database, content.link, 0, publicStorageBase);
    if (!href) return undefined;
    return { id, type: "image", image: cover.url, alt: cover.alt, url: href };
  }
  if (content.type === "file") {
    const cover = await resolveAsset(database, siteId, content.image, publicStorageBase);
    const file = await resolveAsset(database, siteId, content.source.assetId, publicStorageBase);
    if (!cover || cover.assetType !== "image" || !file) return undefined;
    return {
      id,
      type: "file",
      image: cover.url,
      alt: cover.alt,
      source: { kind: "url", url: file.url },
      label: content.label || cover.alt || file.url,
      assetType: file.assetType,
    };
  }
  if (content.type === "link" || content.type === "rich") {
    const image = await resolveAsset(database, siteId, content.assetId, publicStorageBase);
    const href = await resolveChatHref(database, content.link, 0, publicStorageBase);
    if (!image || image.assetType !== "image" || !href) return undefined;
    if (content.type === "link") {
      return {
        id,
        type: content.type,
        url: href,
        target: content.link.target,
        assetId: image.url,
        alt: image.alt,
        description: content.description,
      };
    }
    return {
      id,
      type: content.type,
      assetId: image.url,
      title: content.title,
      description: content.description,
      url: href,
      target: content.link.target,
      alt: image.alt,
    };
  }
  if (content.type === "social") {
    const image = await resolveAsset(database, siteId, content.assetId, publicStorageBase);
    const reach = await presentReach(database, content.reach, publicStorageBase);
    if (!image || image.assetType !== "image" || !reach) return undefined;
    return {
      id,
      type: content.type,
      kind: content.kind,
      assetId: image.url,
      alt: image.alt,
      title: content.title,
      description: content.description,
      reach,
    };
  }
  if (content.type === "choice") {
    return {
      id,
      type: content.type,
      text: content.text,
      ...(content.prompt ? { prompt: content.prompt } : {}),
      ...(content.selection ? { selection: content.selection } : {}),
      ...(content.submit ? { submit: content.submit } : {}),
      options: content.options,
    };
  }
  return { id, type: content.type, text: content.text, ...(content.prompt ? { prompt: content.prompt } : {}), ...(content.submit ? { submit: content.submit } : {}), fields: content.fields };
}

/** Keeps the library card's links, ids, and structure. Replaces visitor-facing wording when the model supplied it. */
export function applySpokenCard(card: ChatPublicMessage, spoken: unknown): ChatPublicMessage {
  if (!spoken || typeof spoken !== "object" || Array.isArray(spoken)) return card;
  const row = spoken as Record<string, unknown>;
  if (card.type === "text") {
    const text = spokenText(row.text, 4_000);
    return text ? { ...card, text } : card;
  }
  if (card.type === "file") {
    const label = spokenText(row.label, 500);
    return label ? { ...card, label } : card;
  }
  if (card.type === "link") {
    const description = spokenText(row.description, 500);
    return description ? { ...card, description } : card;
  }
  if (card.type === "rich") {
    const title = spokenText(row.title, 120);
    const description = spokenText(row.description, 500);
    return { ...card, ...(title ? { title } : {}), ...(description ? { description } : {}) };
  }
  if (card.type === "social") {
    const title = spokenText(row.title, 80);
    const description = spokenText(row.description, 500);
    return {
      ...card,
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      reach: spokenReach(card.reach, row.reach),
    };
  }
  if (card.type === "choice") {
    const text = spokenText(row.text, 2_000);
    const submit = spokenText(row.submit, 80);
    return { ...card, ...(text ? { text } : {}), ...(submit ? { submit } : {}), options: spokenOptions(card.options, row.options) };
  }
  if (card.type === "form") {
    const text = spokenText(row.text, 2_000);
    const submit = spokenText(row.submit, 80);
    return {
      ...card,
      ...(text ? { text } : {}),
      ...(submit ? { submit } : {}),
      fields: spokenFields(card.fields, row.fields),
    };
  }
  return card;
}

function spokenText(value: unknown, limit: number) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || text.length > limit) return undefined;
  return text;
}

function spokenOptions(options: readonly ChatChoiceOption[], value: unknown): readonly ChatChoiceOption[] {
  if (!Array.isArray(value) || value.length !== options.length) return options;
  const labels = value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    return spokenText((item as { label?: unknown }).label, 40);
  });
  if (labels.some((label) => !label) || new Set(labels).size !== labels.length) return options;
  return labels.map((label) => ({ label: label! }));
}

function spokenFields(fields: readonly ChatFormField[], value: unknown): readonly ChatFormField[] {
  if (!Array.isArray(value) || value.length !== fields.length) return fields;
  const next: ChatFormField[] = [];
  for (const [index, field] of fields.entries()) {
    const item = value[index];
    if (!item || typeof item !== "object" || Array.isArray(item)) return fields;
    const row = item as Record<string, unknown>;
    if (row.type !== field.type) return fields;
    const label = spokenText(row.label, 80);
    if (!label) return fields;
    const placeholder = spokenText(row.placeholder, 80);
    const options = field.type === "select" ? spokenOptions(field.options, row.options) : [];
    next.push({ ...field, label, ...(placeholder ? { placeholder } : {}), options });
  }
  if (new Set(next.map((field) => field.label)).size !== next.length) return fields;
  return next;
}

function spokenReach(reach: ChatPublicReach, value: unknown): ChatPublicReach {
  if (!value || typeof value !== "object" || Array.isArray(value)) return reach;
  const row = value as Record<string, unknown>;
  if (reach.type === "method") {
    const text = spokenText(row.text, 500);
    return text ? { type: "method", text } : reach;
  }
  if (!reach.text) return reach;
  const text = spokenText(row.text, 200);
  return text ? { ...reach, text } : reach;
}

export function isPublicMessage(value: unknown): value is ChatPublicMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !isMessageId(row.id)) return false;
  if (typeof row.type !== "string" || !isChatMessageType(row.type)) return false;
  return publicShape(row);
}

function publicShape(row: Record<string, unknown>) {
  if (row.type === "text") return bounded(row.text, 4_000);
  if (row.type === "image") {
    return bounded(row.image, 4_000) && typeof row.alt === "string" && (row.url === undefined || bounded(row.url, 2_048));
  }
  if (row.type === "file") {
    return bounded(row.image, 4_000) && typeof row.alt === "string" && urlSource(row.source) && bounded(row.label, 4_000) && typeof row.assetType === "string" && isChatAssetType(row.assetType);
  }
  if (row.type === "link") {
    return bounded(row.url, 2_048)
      && linkTarget(row.target)
      && bounded(row.assetId, 4_000)
      && typeof row.alt === "string"
      && bounded(row.description, 500);
  }
  if (row.type === "rich") {
    return bounded(row.assetId, 4_000)
      && bounded(row.title, 120)
      && bounded(row.description, 500)
      && bounded(row.url, 2_048)
      && linkTarget(row.target)
      && typeof row.alt === "string";
  }
  if (row.type === "social") {
    return socialKind(row.kind) !== undefined
      && bounded(row.assetId, 4_000)
      && typeof row.alt === "string"
      && bounded(row.title, 80)
      && bounded(row.description, 500)
      && publicReach(row.reach);
  }
  if (row.type === "choice") return bounded(row.text, 2_000) && keptPrompt(row.prompt) && keptLabel(row.submit, 80) && optionsOf(row.options) !== undefined;
  if (row.type === "form") {
    return bounded(row.text, 2_000) && keptPrompt(row.prompt) && keptLabel(row.submit, 80) && fieldsOf(row.fields) !== undefined;
  }
  return false;
}

function selectionOf(value: unknown) {
  if (value === undefined || value === "single") return undefined;
  if (value === "multiple") return "multiple" as const;
  return null;
}

function bounded(value: unknown, limit: number) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= limit;
}

function urlSource(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return row.kind === "url" && bounded(row.url, 4_000);
}

export function libraryMarker(id: string, content: ChatMessageContent) {
  const { type, ...fields } = content;
  return `[[${JSON.stringify({ id, type, ...fields })}]]`;
}

export function validateSubmission(content: ChatMessageContent, value: unknown): ChatSubmissionPayload | undefined {
  if (content.type === "choice") {
    if (content.selection === "multiple") {
      if (!Array.isArray(value) || !value.length || value.length > content.options.length) return undefined;
      const labels: string[] = [];
      for (const item of value) {
        if (typeof item !== "string") return undefined;
        const option = content.options.find((choice) => choice.label === item);
        if (!option || labels.includes(option.label)) return undefined;
        labels.push(option.label);
      }
      return { kind: "choice", labels };
    }
    if (typeof value !== "string") return undefined;
    const option = content.options.find((item) => item.label === value);
    return option ? { kind: "choice", value: option.label, label: option.label } : undefined;
  }
  if (content.type !== "form") return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const fields: { label: string; value: string }[] = [];
  for (const field of content.fields) {
    const raw = row[field.label];
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text || text.length > 1_200) return undefined;
    if (field.type === "select" && !field.options.some((option) => option.label === text)) return undefined;
    fields.push({ label: field.label, value: text });
  }
  const extra = Object.keys(row).filter((key) => !content.fields.some((field) => field.label === key));
  if (extra.length) return undefined;
  return { kind: "form", fields };
}

export function submissionSearchText(payload: ChatSubmissionPayload) {
  if (payload.kind === "choice") return "labels" in payload ? payload.labels.join(" ") : `${payload.value} ${payload.label}`;
  return payload.fields.map((field) => `${field.label} ${field.value}`).join(" ");
}

function sourceOf(value: unknown): ChatAssetSource | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (row.kind !== "asset") return undefined;
  const assetId = uuid(row.assetId);
  return assetId ? { kind: "asset", assetId } : undefined;
}

function reachOf(kind: ChatSocialKind, value: unknown): ChatSocialReach | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (row.type !== kind) return undefined;
  if (kind === "webchat") {
    const text = longText(row.text, 500);
    return text ? { type: "webchat", text } : undefined;
  }
  if (kind === "whatsapp") {
    const phone = typeof row.phone === "string" && /^[1-9]\d{7,14}$/.test(row.phone) ? row.phone : "";
    const text = textOrEmpty(row.text, 200);
    return phone && text !== undefined ? { type: "whatsapp", phone, text } : undefined;
  }
  const link = linkOf(row.link);
  if (!link) return undefined;
  if (kind === "line") {
    const lineId = typeof row.lineId === "string" && /^[A-Za-z0-9._-]{1,40}$/.test(row.lineId) ? row.lineId : "";
    return lineId ? { type: "line", lineId, link } : undefined;
  }
  if (kind === "instagram") {
    const username = typeof row.username === "string" && /^[A-Za-z0-9._]{1,30}$/.test(row.username) ? row.username : "";
    return username ? { type: "instagram", username, link } : undefined;
  }
  return { type: "facebook", link };
}

function publicReach(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (row.type === "method") return bounded(row.text, 500);
  const text = row.text === undefined || (typeof row.text === "string" && row.text.length <= 200);
  return row.type === "link" && bounded(row.url, 2_048) && linkTarget(row.target) && typeof row.detail === "string" && row.detail.length <= 80 && text;
}

function linkOf(value: unknown): ChatLink | undefined {
  if (!isCmsLinkStored(value)) return undefined;
  const id = uuid(value.id);
  if (!id) return undefined;
  return { reference: value.reference, id, target: value.target };
}

function linkTarget(value: unknown): value is "_self" | "_blank" {
  return value === "_self" || value === "_blank";
}

async function presentReach(database: Database, reach: ChatSocialReach, publicStorageBase?: string): Promise<ChatPublicReach | undefined> {
  if (reach.type === "webchat") return { type: "method", text: reach.text };
  if (reach.type === "whatsapp") {
    const text = reach.text ? `?text=${encodeURIComponent(reach.text)}` : "";
    return {
      type: "link",
      url: `https://wa.me/${reach.phone}${text}`,
      target: "_blank",
      detail: reach.phone,
      ...(reach.text ? { text: reach.text } : {}),
    };
  }
  const url = await resolveChatHref(database, reach.link, 0, publicStorageBase);
  if (!url) return undefined;
  const detail = reach.type === "line" ? reach.lineId : reach.type === "instagram" ? reach.username : "";
  return { type: "link", url, target: reach.link.target, detail };
}

async function resolveChatHref(database: Database, link: ChatLink, depth = 0, publicStorageBase?: string): Promise<string | undefined> {
  if (depth > 3) return undefined;
  if (link.reference.startsWith("asset.")) {
    const href = await readNavigableAssetHref(database, link.reference, link.id, publicStorageBase);
    return href ? publicHref(href) : undefined;
  }
  const moduleKey = link.reference.slice("module.".length);
  const row = await readEntryLinkTarget(database, moduleKey, link.id);
  if (!row) return undefined;
  if (row.route_path) return publicHref(row.route_path);
  if (cmsModuleKindHasPages(row.type)) {
    try {
      return publicHref(joinRoutePath(row.route_prefix, `/${link.id}`));
    } catch {
      return undefined;
    }
  }
  const nested = row.links.map(linkOf).find(Boolean);
  if (!nested || (nested.reference === link.reference && nested.id === link.id)) return undefined;
  return resolveChatHref(database, nested, depth + 1, publicStorageBase);
}

function publicHref(value: string) {
  const href = value.trim();
  if (!href || href.length > 2_048 || /[\u0000-\u001f\u007f]/.test(href)) return undefined;
  if (href.startsWith("https://") || href.startsWith("http://")) {
    try {
      return new URL(href).toString();
    } catch {
      return undefined;
    }
  }
  if (href.startsWith("/") && !href.startsWith("//")) return href;
  return undefined;
}

async function resolveAsset(database: Database, siteId: string, assetId: string, publicStorageBase?: string) {
  const assets = await resolveChatAssets(database, siteId, [assetId], publicStorageBase);
  const asset = assets.get(assetId);
  if (!asset) return undefined;
  return { url: asset.url, alt: asset.alt, assetType: asset.type as ChatAssetType };
}

function optionsOf(value: unknown): readonly ChatChoiceOption[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) return undefined;
  const options: ChatChoiceOption[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    const row = item as Record<string, unknown>;
    const label = shortText(row.label, 40);
    if (!label || options.some((option) => option.label === label)) return undefined;
    options.push({ label });
  }
  return options;
}

function fieldsOf(value: unknown): readonly ChatFormField[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) return undefined;
  const fields: ChatFormField[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    const row = item as Record<string, unknown>;
    const label = labelOf(row.label);
    const type = fieldType(row.type);
    const placeholder = textOrEmpty(row.placeholder, 80);
    if (!label || !type || placeholder === undefined || fields.some((field) => field.label === label)) return undefined;
    const options = type === "select" ? optionsOf(row.options) : [];
    if (type === "select" && !options?.length) return undefined;
    fields.push({ label, type, ...(placeholder ? { placeholder } : {}), options: options ?? [] });
  }
  return fields;
}

function fieldType(value: unknown): ChatFieldType | undefined {
  return typeof value === "string" && (chatFieldTypes as readonly string[]).includes(value) ? value as ChatFieldType : undefined;
}

function socialKind(value: unknown): ChatSocialKind | undefined {
  return typeof value === "string" && (chatSocialKinds as readonly string[]).includes(value) ? value as ChatSocialKind : undefined;
}

function labelOf(value: unknown) {
  return shortText(value, 80);
}

function longText(value: unknown, limit: number) {
  return shortText(value, limit);
}

function textOrEmpty(value: unknown, limit: number) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text.length > limit ? undefined : text;
}

function optionalPrompt(value: unknown) {
  return optionalLabel(value, 400);
}

function optionalLabel(value: unknown, limit: number) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return undefined;
  return text.length > limit ? null : text;
}

function keptPrompt(value: unknown) {
  return keptLabel(value, 400);
}

function keptLabel(value: unknown, limit: number) {
  return value === undefined || bounded(value, limit);
}

function shortText(value: unknown, limit: number) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || text.length > limit) return undefined;
  return text;
}

function uuid(value: unknown) {
  return typeof value === "string" && uuidPattern.test(value) ? value.toLowerCase() : undefined;
}
