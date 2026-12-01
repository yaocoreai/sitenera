import { s } from "@platform/schema/index.ts";
import { smtpAddress } from "./account.ts";
import type {
  Email,
  EmailAddress,
  EmailEnvelope,
  EmailMessage,
  EmailReceipt,
} from "./contracts.ts";
import type { EmailUsageStore } from "./usage.ts";

export { emailAccountKey, isSmtpAddress, smtpAddress } from "./account.ts";

const singleLine = /^[^\r\n]+$/;
const purposeValue = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const emailValue = smtpAddress();
const displayName = s.string().trim().min(1).max(128).pattern(singleLine);
const subjectValue = s.string().trim().min(1).max(998).pattern(singleLine);

export function createEmailService(
  input: Readonly<{
    deliver: (message: EmailEnvelope) => Promise<EmailReceipt>;
    usage: EmailUsageStore;
  }>,
): Email {
  const usage = input.usage;
  return Object.freeze({
    async send(message: EmailMessage) {
      const envelope = normalizeMessage(message);
      const purpose = readPurpose(message.purpose);
      const receipt = await input.deliver(envelope);
      try {
        await usage.record(purpose, new Date().toISOString());
      } catch {
      }
      return receipt;
    },
  });
}

function normalizeMessage(message: EmailMessage): EmailEnvelope {
  if (!message || typeof message !== "object") throw new TypeError("Invalid email message");
  const to = normalizeRecipients(message.to);
  const subject = readSubject(message.subject);
  const text = optionalBody(message.text);
  const html = optionalBody(message.html);
  if (!text && !html) throw new Error("Email body is required");
  const replyTo = message.replyTo === undefined
    ? undefined
    : normalizeAddress(message.replyTo, "reply-to");
  return Object.freeze({
    to,
    subject,
    ...(text ? { text } : {}),
    ...(html ? { html } : {}),
    ...(replyTo ? { replyTo } : {}),
  });
}

function normalizeRecipients(value: EmailMessage["to"]): readonly EmailAddress[] {
  const items = Array.isArray(value) ? value : [value];
  if (items.length === 0) throw new Error("Email recipient is required");
  return Object.freeze(items.map((item) => normalizeAddress(item, "recipient")));
}

function normalizeAddress(value: unknown, label: string): EmailAddress {
  if (!value || typeof value !== "object") throw new Error(`Invalid email ${label}`);
  const candidate = value as { email?: unknown; name?: unknown };
  const parsed = emailValue.safeParse(candidate.email);
  if (!parsed.success) {
    throw new Error(`Invalid email ${label}`);
  }
  if (candidate.name === undefined) return Object.freeze({ email: parsed.data });
  const name = displayName.safeParse(candidate.name);
  if (!name.success) throw new Error(`Invalid email ${label}`);
  return Object.freeze({ email: parsed.data, name: name.data });
}

function readPurpose(value: unknown) {
  if (typeof value !== "string" || value.length > 64 || !purposeValue.test(value)) {
    throw new Error("Invalid email purpose");
  }
  return value;
}

function readSubject(value: unknown) {
  const parsed = subjectValue.safeParse(value);
  if (!parsed.success) throw new Error("Invalid email subject");
  return parsed.data;
}

function optionalBody(value: unknown) {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TypeError("Invalid email message");
  const body = value.trim();
  return body ? body : undefined;
}
