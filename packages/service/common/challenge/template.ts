import { log } from "@platform/log/index.ts";
import type { Config } from "../config/contracts.ts";

const templateKey = "challenge.email.template";

export type ChallengeEmailTemplate = Readonly<{
  subject: string;
  text: string;
  html: string;
}>;

const defaults: ChallengeEmailTemplate = Object.freeze({
  subject: "Your verification code",
  text: "Your verification code is {{code}}. It expires in {{expiresInMinutes}} minutes.",
  html: "<p>Your verification code is <strong>{{code}}</strong>.</p><p>It expires in {{expiresInMinutes}} minutes.</p>",
});

export async function readChallengeEmailTemplate(config: Pick<Config, "get">): Promise<ChallengeEmailTemplate> {
  const record = await config.get(templateKey);
  return record ? safeTemplate(record.value) : defaults;
}

export function renderChallengeEmailTemplate(
  template: string,
  values: Readonly<Record<"code" | "expiresInMinutes", string>>,
) {
  return template.replace(/{{\s*(code|expiresInMinutes)\s*}}/g, (_, key: "code" | "expiresInMinutes") => values[key]);
}

function parseTemplate(value: unknown): ChallengeEmailTemplate {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Invalid challenge email template");
  }
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => key !== "subject" && key !== "text" && key !== "html")) {
    throw new TypeError("Invalid challenge email template");
  }
  const parsed = Object.freeze({
    subject: templateField(input.subject, defaults.subject, 998),
    text: templateField(input.text, defaults.text, 20_000),
    html: templateField(input.html, defaults.html, 40_000),
  });
  if (/[\r\n]/.test(parsed.subject)) throw new TypeError("Invalid challenge email template");
  for (const field of Object.values(parsed)) {
    for (const match of field.matchAll(/{{\s*([A-Za-z][A-Za-z0-9]*)\s*}}/g)) {
      if (match[1] !== "code" && match[1] !== "expiresInMinutes") {
        throw new TypeError("Invalid challenge email template placeholder");
      }
    }
  }
  if (!/{{\s*code\s*}}/.test(parsed.text) && !/{{\s*code\s*}}/.test(parsed.html)) {
    throw new TypeError("Challenge email template must include the code");
  }
  return parsed;
}

function safeTemplate(value: unknown): ChallengeEmailTemplate {
  try {
    return parseTemplate(value);
  } catch (error) {
    log.error({
      module: "challenge",
      feature: "email-template",
      message: templateKey,
      error: error instanceof Error ? error.name : "UnknownError",
    });
    return defaults;
  }
}

function templateField(value: unknown, fallback: string, maximum: number) {
  if (value === undefined) return fallback;
  if (typeof value !== "string") throw new TypeError("Invalid challenge email template");
  const result = value.trim();
  if (!result || result.length > maximum) throw new TypeError("Invalid challenge email template");
  return result;
}
