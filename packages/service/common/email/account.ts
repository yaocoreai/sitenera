import { s } from "@platform/schema/index.ts";
import type { EmailAccount, EmailAccountConfig } from "./contracts.ts";

const smtpEmail = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const singleLine = /^[^\r\n]+$/;

export const emailAccountKey = "email.account";

export function isSmtpAddress(value: string): boolean {
  return value.length <= 254 && smtpEmail.test(value);
}

export function smtpAddress() {
  return s.string().trim().email().check(isSmtpAddress);
}

const hostValue = () => s.string().trim().lowercase().hostname();
const portValue = () => s.integer().min(1).max(65535);
const passwordValue = () => s.string().trim().min(1).max(256).pattern(singleLine);
const nameValue = () => s.string().trim().min(1).max(128).pattern(singleLine);

export const emailAccountSchema = s.object({
  host: hostValue(),
  port: portValue(),
  security: s.literal("tls"),
  username: smtpAddress(),
  password: passwordValue(),
  from: s.object({
    email: smtpAddress(),
    name: nameValue(),
  }),
});

export type EmailAccountDraft = Readonly<{
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  from?: Readonly<{ email?: string; name?: string }>;
}>;

export function readEmailAccountDraft(value: unknown): EmailAccountDraft | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const from = record.from && typeof record.from === "object" && !Array.isArray(record.from)
    ? record.from as Record<string, unknown>
    : undefined;
  const host = readOptional(hostValue(), record.host);
  const port = readOptional(portValue(), record.port);
  const username = readOptional(smtpAddress(), record.username);
  const password = readOptional(passwordValue(), record.password);
  const fromEmail = from ? readOptional(smtpAddress(), from.email) : undefined;
  const fromName = from ? readOptional(nameValue(), from.name) : undefined;
  const draft: {
    host?: string;
    port?: number;
    username?: string;
    password?: string;
    from?: { email?: string; name?: string };
  } = {};
  if (host) draft.host = host;
  if (port) draft.port = port;
  if (username) draft.username = username;
  if (password) draft.password = password;
  if (fromEmail || fromName) {
    draft.from = {
      ...(fromEmail ? { email: fromEmail } : {}),
      ...(fromName ? { name: fromName } : {}),
    };
  }
  return Object.keys(draft).length > 0 ? Object.freeze(draft) : undefined;
}

function readOptional<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, value: unknown): T | undefined {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function parseEmailAccount(value: unknown): EmailAccountConfig {
  try {
    const parsed = emailAccountSchema.parse(value);
    return Object.freeze({
      host: parsed.host,
      port: parsed.port,
      security: "tls",
      username: parsed.username,
      password: parsed.password,
      from: Object.freeze({
        email: parsed.from.email,
        name: parsed.from.name,
      }),
    });
  } catch (error) {
    throw new Error("Invalid email account", { cause: error });
  }
}

export function emailAccountIdentity(account: EmailAccountConfig): EmailAccount {
  return Object.freeze({
    host: account.host,
    port: account.port,
    security: account.security,
    username: account.username,
    from: account.from,
  });
}
