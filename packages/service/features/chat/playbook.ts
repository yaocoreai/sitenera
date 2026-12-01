import { ChatError } from "./errors.ts";

export type ChatGreeting = Readonly<{
  text: string;
  assetId?: string;
}>;

export type ChatCatalogBinding = Readonly<{
  moduleId: string;
  fieldKeys: readonly string[];
}>;

export type ChatFormField = Readonly<{
  key: string;
  label: string;
  type: "text" | "email" | "tel" | "textarea" | "single";
  required: boolean;
  options: readonly Readonly<{ value: string; label: string }>[];
}>;

export type ChatForm = Readonly<{
  id: string;
  title: string;
  fields: readonly ChatFormField[];
}>;

export type ChatHandoff = Readonly<{
  id: string;
  label: string;
  kind: "whatsapp" | "link";
  value: string;
}>;

export type ChatFlow = Readonly<{
  id: string;
  title: string;
  keywords: readonly string[];
  action: "reply" | "form" | "handoff";
  text: string;
  assetId?: string;
  formId?: string;
  handoffId?: string;
}>;

export type ChatPlaybook = Readonly<{
  greetings: readonly ChatGreeting[];
  guidance: string;
  catalog: readonly ChatCatalogBinding[];
  flows: readonly ChatFlow[];
  forms: readonly ChatForm[];
  handoffs: readonly ChatHandoff[];
}>;

export const emptyChatPlaybook: ChatPlaybook = {
  greetings: [],
  guidance: "",
  catalog: [],
  flows: [],
  forms: [],
  handoffs: [],
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function readChatPlaybook(document: string): ChatPlaybook {
  const text = document.trim();
  if (!text) return emptyChatPlaybook;
  try {
    return normalizePlaybook(JSON.parse(text));
  } catch {
    return emptyChatPlaybook;
  }
}

export function writeChatPlaybook(value: unknown): string {
  const playbook = normalizePlaybook(value);
  const document = JSON.stringify(playbook);
  if (document.length > 16_000) throw new ChatError(400, "chat_invalid", "Chat setup is too large");
  return document;
}

export function visibleGreetings(playbook: ChatPlaybook, welcome: string): readonly ChatGreeting[] {
  if (playbook.greetings.length) return playbook.greetings;
  const text = welcome.trim();
  return text ? [{ text }] : [];
}

export function matchChatFlow(
  playbook: ChatPlaybook,
  input: Readonly<{ flowId?: string; content: string }>,
) {
  if (input.flowId) {
    const flow = playbook.flows.find((item) => item.id === input.flowId);
    if (!flow) throw new ChatError(400, "chat_invalid", "That option is not available");
    return flow;
  }
  const text = input.content.trim().toLowerCase();
  if (!text) return undefined;
  return playbook.flows.find((flow) => flow.keywords.some((keyword) => text.includes(keyword.toLowerCase())));
}

export function handoffUrl(handoff: ChatHandoff) {
  if (handoff.kind === "whatsapp") return `https://wa.me/${handoff.value}`;
  return handoff.value;
}

export function submissionValues(form: ChatForm, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ChatError(400, "chat_invalid", "Form values are invalid");
  }
  const source = input as Record<string, unknown>;
  const values: Record<string, string> = {};
  for (const field of form.fields) {
    const raw = source[field.key];
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!value) {
      if (field.required) throw new ChatError(400, "chat_invalid", "A required answer is missing");
      continue;
    }
    if (value.length > 2_000) throw new ChatError(400, "chat_invalid", "An answer is too long");
    if (field.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      throw new ChatError(400, "chat_invalid", "An email address is invalid");
    }
    if (field.type === "tel" && !/^[0-9+().\-\s]{6,32}$/.test(value)) {
      throw new ChatError(400, "chat_invalid", "A phone number is invalid");
    }
    if (field.type === "single" && !field.options.some((option) => option.value === value)) {
      throw new ChatError(400, "chat_invalid", "An answer is not one of the options");
    }
    values[field.key] = value;
  }
  return values;
}

export function assetIdsInValue(value: unknown, found: string[] = []) {
  if (!value || typeof value !== "object") return found;
  if (Array.isArray(value)) {
    for (const item of value) assetIdsInValue(item, found);
    return found;
  }
  const record = value as Record<string, unknown>;
  const reference = typeof record.reference === "string" ? record.reference : "";
  const id = typeof record.id === "string" ? record.id : "";
  if (reference.startsWith("asset.") && uuidPattern.test(id)) found.push(id);
  for (const nested of Object.values(record)) assetIdsInValue(nested, found);
  return found;
}

function normalizePlaybook(value: unknown): ChatPlaybook {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ChatError(400, "chat_invalid", "Chat setup is invalid");
  }
  const record = value as Record<string, unknown>;
  const forms = list(record.forms, 8, "forms").map(formFrom);
  const handoffs = list(record.handoffs, 8, "handoffs").map(handoffFrom);
  const formIds = new Set(forms.map((form) => form.id));
  const handoffIds = new Set(handoffs.map((handoff) => handoff.id));
  return {
    greetings: list(record.greetings, 5, "greetings").map(greetingFrom),
    guidance: text(record.guidance, 2_000),
    catalog: list(record.catalog, 8, "catalog").map(bindingFrom),
    forms,
    handoffs,
    flows: list(record.flows, 20, "flows").map((item) => flowFrom(item, formIds, handoffIds)),
  };
}

function greetingFrom(value: unknown): ChatGreeting {
  const record = recordOf(value, "greeting");
  const textValue = text(record.text, 500);
  const assetId = optionalId(record.assetId);
  if (!textValue && !assetId) throw new ChatError(400, "chat_invalid", "A greeting needs text or an asset");
  return { text: textValue, ...(assetId ? { assetId } : {}) };
}

function bindingFrom(value: unknown): ChatCatalogBinding {
  const record = recordOf(value, "catalog binding");
  const moduleId = requiredId(record.moduleId, "module");
  const fieldKeys = list(record.fieldKeys, 12, "fields").map((item) => {
    const key = typeof item === "string" ? item.trim() : "";
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(key)) throw new ChatError(400, "chat_invalid", "A catalog field is invalid");
    return key;
  });
  return { moduleId, fieldKeys: [...new Set(fieldKeys)] };
}

function formFrom(value: unknown): ChatForm {
  const record = recordOf(value, "form");
  const fields = list(record.fields, 8, "fields").map(fieldFrom);
  const keys = new Set<string>();
  for (const field of fields) {
    if (keys.has(field.key)) throw new ChatError(400, "chat_invalid", "A form field is repeated");
    keys.add(field.key);
  }
  return {
    id: requiredId(record.id, "form"),
    title: requiredText(record.title, 80, "form title"),
    fields,
  };
}

function fieldFrom(value: unknown): ChatFormField {
  const record = recordOf(value, "field");
  const type = record.type;
  if (type !== "text" && type !== "email" && type !== "tel" && type !== "textarea" && type !== "single") {
    throw new ChatError(400, "chat_invalid", "A form field type is invalid");
  }
  const options = type === "single" ? list(record.options, 8, "options").map(optionFrom) : [];
  if (type === "single" && !options.length) throw new ChatError(400, "chat_invalid", "A choice field needs options");
  const key = typeof record.key === "string" ? record.key.trim() : "";
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(key)) throw new ChatError(400, "chat_invalid", "A form field key is invalid");
  return {
    key,
    label: requiredText(record.label, 80, "field label"),
    type,
    required: record.required === true,
    options,
  };
}

function optionFrom(value: unknown) {
  const record = recordOf(value, "option");
  const optionValue = requiredText(record.value, 40, "option");
  return { value: optionValue, label: requiredText(record.label, 80, "option label") };
}

function handoffFrom(value: unknown): ChatHandoff {
  const record = recordOf(value, "handoff");
  const kind = record.kind === "whatsapp" || record.kind === "link" ? record.kind : undefined;
  if (!kind) throw new ChatError(400, "chat_invalid", "A handoff kind is invalid");
  const raw = requiredText(record.value, 500, "handoff target");
  if (kind === "whatsapp" && !/^[1-9][0-9]{7,14}$/.test(raw)) {
    throw new ChatError(400, "chat_invalid", "A WhatsApp number needs a country code and digits only");
  }
  if (kind === "link" && !httpsUrl(raw)) throw new ChatError(400, "chat_invalid", "A social link must use https");
  return {
    id: requiredId(record.id, "handoff"),
    label: requiredText(record.label, 80, "handoff label"),
    kind,
    value: raw,
  };
}

function flowFrom(value: unknown, formIds: ReadonlySet<string>, handoffIds: ReadonlySet<string>): ChatFlow {
  const record = recordOf(value, "flow");
  const action = record.action === "reply" || record.action === "form" || record.action === "handoff" ? record.action : undefined;
  if (!action) throw new ChatError(400, "chat_invalid", "A flow action is invalid");
  const keywords = list(record.keywords, 12, "keywords").map((item) => {
    const keyword = typeof item === "string" ? item.trim() : "";
    if (keyword.length < 2 || keyword.length > 40) throw new ChatError(400, "chat_invalid", "A keyword must be a short phrase");
    return keyword;
  });
  const assetId = optionalId(record.assetId);
  const reply = text(record.text, 2_000);
  const formId = optionalId(record.formId);
  const handoffId = optionalId(record.handoffId);
  if (action === "reply" && !reply && !assetId) throw new ChatError(400, "chat_invalid", "A reply needs text or an asset");
  if (action === "form" && (!formId || !formIds.has(formId))) throw new ChatError(400, "chat_invalid", "A flow form is missing");
  if (action === "handoff" && (!handoffId || !handoffIds.has(handoffId))) {
    throw new ChatError(400, "chat_invalid", "A flow handoff is missing");
  }
  return {
    id: requiredId(record.id, "flow"),
    title: requiredText(record.title, 80, "flow title"),
    keywords,
    action,
    text: reply,
    ...(assetId ? { assetId } : {}),
    ...(formId ? { formId } : {}),
    ...(handoffId ? { handoffId } : {}),
  };
}

function httpsUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function list(value: unknown, max: number, label: string) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw new ChatError(400, "chat_invalid", `Too many ${label}`);
  return value;
}

function recordOf(value: unknown, label: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ChatError(400, "chat_invalid", `A ${label} is invalid`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new ChatError(400, "chat_invalid", "Chat text is invalid");
  const trimmed = value.trim();
  if ([...trimmed].length > max) throw new ChatError(400, "chat_invalid", "Chat text is too long");
  return trimmed;
}

function requiredText(value: unknown, max: number, label: string) {
  const trimmed = text(value, max);
  if (!trimmed) throw new ChatError(400, "chat_invalid", `A ${label} is required`);
  return trimmed;
}

function requiredId(value: unknown, label: string) {
  const id = optionalId(value);
  if (!id) throw new ChatError(400, "chat_invalid", `A ${label} id is invalid`);
  return id;
}

function optionalId(value: unknown) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !uuidPattern.test(value)) {
    throw new ChatError(400, "chat_invalid", "An id is invalid");
  }
  return value.toLowerCase();
}
