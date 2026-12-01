import type { Config } from "../../common/config/contracts.ts";

export type SurveyNotice = Readonly<{ subject: string; text: string; html: string }>;
export type SurveyInboxNotice = Readonly<{ title: string; body: string }>;

export type SurveySettings = Readonly<{
  defaultAdminEmail: string;
  maxFileSize: number;
  fileExtensions: readonly string[];
  notifications: Readonly<{
    submitterEmail: SurveyNotice;
    adminEmail: SurveyNotice;
    adminInbox: SurveyInboxNotice;
  }>;
}>;

const reference = "{{reference}}";

export const defaultSurveySettings: SurveySettings = {
  defaultAdminEmail: "",
  maxFileSize: 5 * 1024 * 1024,
  fileExtensions: ["*"],
  notifications: {
    submitterEmail: {
      subject: `We received ${reference}`,
      text: `Your reference is ${reference}.`,
      html: `<p>Your reference is ${reference}.</p>`,
    },
    adminEmail: {
      subject: `New submission ${reference}`,
      text: `A survey was submitted. Reference ${reference}.`,
      html: `<p>A survey was submitted. Reference ${reference}.</p>`,
    },
    adminInbox: {
      title: `Submission ${reference}`,
      body: `Reference ${reference}.`,
    },
  },
};

export function surveySettingsKey(_siteId?: string) {
  return "survey.settings";
}

export async function readSurveySettings(config: Config, siteId?: string): Promise<SurveySettings> {
  const stored = await config.get(surveySettingsKey(siteId));
  return normalizeSurveySettings(stored?.value) ?? defaultSurveySettings;
}

export async function writeSurveySettings(config: Config, siteId: string | undefined, value: unknown) {
  const settings = normalizeSurveySettings(value);
  if (!settings) throw new Error("Invalid survey settings");
  const saved = await config.set(surveySettingsKey(siteId), { value: settings, visibility: "private" });
  return normalizeSurveySettings(saved.value) ?? settings;
}

const noticeToken = /\{\{(reference|fields\.([a-z][a-z0-9]*(?:_[a-z0-9]+)*))\}\}/g;

export function applyReference(template: string, code: string) {
  return template.split("{{reference}}").join(code);
}

export function applyNoticeTemplate(
  template: string,
  values: { reference: string; fields: Readonly<Record<string, string>> },
  mode: "text" | "html" | "subject" = "text",
) {
  return template.replace(noticeToken, (match, token: string, key?: string) => {
    if (token !== "reference" && !key) return match;
    const raw = token === "reference" ? values.reference : values.fields[key ?? ""] ?? "";
    if (mode === "html") return escapeHtml(raw).replace(/\r\n|\r|\n/g, "<br>");
    if (mode === "subject") return raw.replace(/\s+/g, " ").trim();
    return raw;
  });
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function normalizeSurveySettings(value: unknown): SurveySettings | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const notifications = row.notifications;
  if (!notifications || typeof notifications !== "object" || Array.isArray(notifications)) return undefined;
  const notes = notifications as Record<string, unknown>;
  const submitter = notice(notes.submitterEmail);
  const admin = notice(notes.adminEmail);
  const inbox = inboxNotice(notes.adminInbox);
  const maxFileSize = Number(row.maxFileSize);
  const fileExtensions = readFileExtensions(row.fileExtensions);
  if (!submitter || !admin || !inbox || !fileExtensions) return undefined;
  if (!Number.isSafeInteger(maxFileSize) || maxFileSize < 1 || maxFileSize > 25 * 1024 * 1024) return undefined;
  const email = typeof row.defaultAdminEmail === "string" ? row.defaultAdminEmail.trim() : "";
  if (email && !emailLooksValid(email)) return undefined;
  if (!containsReference(submitter.subject, submitter.text, submitter.html)) return undefined;
  if (!containsReference(admin.subject, admin.text, admin.html)) return undefined;
  if (!containsReference(inbox.title, inbox.body)) return undefined;
  return { defaultAdminEmail: email, maxFileSize, fileExtensions, notifications: { submitterEmail: submitter, adminEmail: admin, adminInbox: inbox } };
}

export function readFileExtensions(value: unknown): string[] | undefined {
  if (value == null || value === "") return ["*"];
  const source = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[\s,]+/) : undefined;
  if (!source) return undefined;
  const tokens: string[] = [];
  for (const item of source) {
    if (typeof item !== "string") return undefined;
    if (item.trim()) tokens.push(item);
  }
  if (!tokens.length) return ["*"];
  if (tokens.length > 40) return undefined;
  const seen = new Set<string>();
  const list: string[] = [];
  for (const item of tokens) {
    if (item.trim() === "*") {
      seen.add("*");
      continue;
    }
    const body = item.trim().replace(/^\.+/, "").toLowerCase();
    if (!/^[a-z0-9]{1,16}$/.test(body)) return undefined;
    const extension = `.${body}`;
    if (seen.has(extension)) continue;
    seen.add(extension);
    list.push(extension);
  }
  return seen.has("*") ? ["*"] : list;
}

function notice(value: unknown): SurveyNotice | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.subject !== "string" || typeof row.text !== "string" || typeof row.html !== "string") return undefined;
  if (!row.subject.trim() || row.subject.length > 998 || !row.text.trim() || !row.html.trim()) return undefined;
  return { subject: row.subject, text: row.text, html: row.html };
}

function inboxNotice(value: unknown): SurveyInboxNotice | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.title !== "string" || typeof row.body !== "string" || !row.title.trim() || !row.body.trim()) return undefined;
  if (row.title.length > 240) return undefined;
  return { title: row.title, body: row.body };
}

function containsReference(...parts: string[]) {
  return parts.some((part) => part.includes("{{reference}}"));
}

function emailLooksValid(value: string) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
