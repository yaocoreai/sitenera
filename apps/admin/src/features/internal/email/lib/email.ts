import { t, msg } from "@admin/common/i18n";
import { HttpError } from "@admin/api/http/error";
import type { EmailAccount } from "@admin/api/modules/email";

export const EMAIL_MENU_NODE_KEY = "internal-email";
export const EMAIL_UPDATE_ACTION = "email.account.update";
export const EMAIL_TEST_ACTION = "email.test.send";

export type EmailAccountRecord = EmailAccount;

export type EmailFormValues = {
  host: string;
  port: number | undefined;
  security: "tls";
  username: string;
  password: string;
  fromEmail: string;
  fromName: string;
};

const smtpEmail = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const looseEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type EmailTestFormValues = {
  to: string;
  subject: string;
  text: string;
};

const fieldByIssuePath = {
  host: "host",
  port: "port",
  username: "username",
  password: "password",
  "from.email": "fromEmail",
  "from.name": "fromName",
} as const satisfies Record<string, keyof EmailFormValues>;

const testFieldByIssuePath = {
  to: "to",
  subject: "subject",
  text: "text",
} as const satisfies Record<string, keyof EmailTestFormValues>;

export function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? t(error.message) : t(fallback);
}

export function isEmailHost(value: string) {
  const host = value.trim().toLowerCase();
  if (!host) return false;
  try {
    return new URL(`https://${host}`).hostname === host;
  } catch {
    return false;
  }
}

export function isSmtpAddress(value: string) {
  const email = value.trim();
  return email.length > 0 && email.length <= 254 && looseEmail.test(email) && smtpEmail.test(email);
}

export function emailFieldIssues(error: unknown) {
  return mapFieldIssues(error, fieldByIssuePath);
}

export function emailTestFieldIssues(error: unknown) {
  return mapFieldIssues(error, testFieldByIssuePath);
}

export function createEmailTestFormValues(): EmailTestFormValues {
  return {
    to: "",
    subject: msg("Email service test"),
    text: msg("This message confirms the email service can send mail."),
  };
}

function mapFieldIssues<TField extends string>(
  error: unknown,
  fields: Readonly<Record<string, TField>>,
) {
  if (!(error instanceof HttpError) || !isRecord(error.details) || !Array.isArray(error.details.issues)) {
    return [];
  }
  return error.details.issues.flatMap((issue) => {
    if (!isRecord(issue) || typeof issue.path !== "string" || typeof issue.message !== "string") return [];
    const path = issue.path in fields ? fields[issue.path] : undefined;
    if (!path) return [];
    return [{
      path,
      message: issue.message,
      type: typeof issue.code === "string" ? issue.code : "validate",
    }];
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function draftNeedsPassword(values: EmailFormValues | undefined) {
  if (!values || !isStoredPort(values.port)) return false;
  return values.host.trim() !== ""
    && values.username.trim() !== ""
    && values.fromEmail.trim() !== ""
    && values.fromName.trim() !== ""
    && values.password.trim() === "";
}

function isStoredPort(port: number | undefined): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function emailAccountDraft(error: unknown): EmailFormValues | undefined {
  if (!(error instanceof HttpError) || !isRecord(error.details) || !isRecord(error.details.draft)) {
    return undefined;
  }
  const draft = error.details.draft;
  const from = isRecord(draft.from) ? draft.from : undefined;
  const values = createEmptyEmailFormValues();
  values.port = undefined;
  if (typeof draft.host === "string") values.host = draft.host;
  if (typeof draft.port === "number") values.port = draft.port;
  if (typeof draft.username === "string") values.username = draft.username;
  if (typeof draft.password === "string") values.password = draft.password;
  if (from && typeof from.email === "string") values.fromEmail = from.email;
  if (from && typeof from.name === "string") values.fromName = from.name;
  return values;
}

export function createEmptyEmailFormValues(): EmailFormValues {
  return {
    host: "",
    port: 465,
    security: "tls",
    username: "",
    password: "",
    fromEmail: "",
    fromName: "",
  };
}

export function normalizeEmailFormValues(values: EmailFormValues): EmailFormValues {
  return {
    host: values.host.trim().toLowerCase(),
    port: values.port,
    security: "tls",
    username: values.username.trim(),
    password: values.password.trim(),
    fromEmail: values.fromEmail.trim(),
    fromName: values.fromName.trim(),
  };
}

export function buildEmailFormValues(account: EmailAccountRecord): EmailFormValues {
  return {
    host: account.host,
    port: account.port,
    security: "tls",
    username: account.username,
    password: account.password,
    fromEmail: account.from.email,
    fromName: account.from.name,
  };
}

export function hasEmailFormChanges(account: EmailAccountRecord, values: EmailFormValues) {
  if (account.visibility !== "private") return true;
  const next = normalizeEmailFormValues(values);
  return account.host !== next.host
    || account.port !== next.port
    || account.username !== next.username
    || account.password !== next.password
    || account.from.email !== next.fromEmail
    || account.from.name !== next.fromName;
}
