import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { RequestContext } from "../route/controller.ts";
import type { Config, ConfigRecord } from "../config/contracts.ts";
import { emailAccountKey, parseEmailAccount, readEmailAccountDraft } from "./account.ts";
import { emailPurposes } from "./contracts.ts";
import { createEmailUsageStore } from "./usage.ts";
import { emailValidator } from "./validator.ts";

function cloudflareEmail(ctx: RequestContext) {
  const { deployment, environment } = ctx.app.platform;
  if (deployment !== "workers" || isRemoteProxyEnabled(environment)) return undefined;
  const from = typeof environment.EMAIL_FROM === "string" ? environment.EMAIL_FROM.trim() : "";
  const binding = environment.EMAIL as { send?: unknown } | undefined;
  return { type: "cloudflare" as const, from: from || null, configured: Boolean(from) && typeof binding?.send === "function" };
}

export async function readAdminEmail(ctx: RequestContext) {
  const transport = cloudflareEmail(ctx);
  if (transport) return ctx.json(transport);
  const config = await ctx.app.config();
  try {
    const record = await readEmailConfig(config);
    if (!record) ctx.fail(404, "email_not_found", "Email account is not configured");
    try {
      return ctx.json(presentEmailAccount(record));
    } catch (error) {
      if (error instanceof Error && error.message === "Invalid email account") {
        const draft = readEmailAccountDraft(record.value);
        ctx.fail(409, "email_account_invalid", error.message, draft ? { draft } : undefined);
      }
      failEmail(ctx, error);
    }
  } catch (error) {
    failEmail(ctx, error);
  }
}

export async function updateAdminEmail(ctx: RequestContext) {
  if (cloudflareEmail(ctx)) {
    ctx.fail(409, "email_transport_managed", "Cloudflare Email Sending is managed by the Worker deployment");
  }
  const body = ctx.parse(emailValidator.update, ctx.body ?? {}, "body");
  const config = await ctx.app.config();
  try {
    const record = await config.set(
      emailAccountKey,
      { value: body, visibility: "private" },
      adminActor(ctx),
    );
    return ctx.json(presentEmailAccount(record));
  } catch (error) {
    failEmail(ctx, error);
  }
}

export async function readAdminEmailUsage(ctx: RequestContext) {
  const usage = createEmailUsageStore(() => ctx.app.database());
  return ctx.json(await usage.list());
}

export async function testAdminEmail(ctx: RequestContext) {
  const body = ctx.parse(emailValidator.test, ctx.body ?? {}, "body");
  try {
    const receipt = await (await ctx.app.email()).send({
      purpose: emailPurposes.adminTest,
      to: { email: body.to },
      subject: body.subject,
      text: body.text,
    });
    return ctx.json({ id: receipt.id });
  } catch (error) {
    failEmailTest(ctx, error);
  }
}

async function readEmailConfig(config: Config) {
  return config.get(emailAccountKey);
}

function presentEmailAccount(record: ConfigRecord) {
  const account = parseEmailAccount(record.value);
  return {
    type: "smtp" as const,
    host: account.host,
    port: account.port,
    security: account.security,
    username: account.username,
    password: account.password,
    from: account.from,
    visibility: record.visibility,
    version: record.version,
    updatedAt: record.updatedAt,
  };
}

function adminActor(ctx: RequestContext) {
  const auth = ctx.state.auth;
  if (!auth || auth.audience !== "admin") {
    ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  }
  return auth.user.account ?? auth.accountId;
}

function failEmailTest(ctx: RequestContext, error: unknown): never {
  if (error instanceof ServiceFailure) throw error;
  if (error instanceof Error) {
    if (error.message === "Email account is not configured") {
      ctx.fail(404, "email_not_found", error.message);
    }
    if (error.message === "Email account must be private" || error.message === "Invalid email account") {
      ctx.fail(409, "email_account_invalid", error.message);
    }
    if (error.message === "Cloudflare Email Sending is not configured") {
      ctx.fail(503, "email_transport_unavailable", error.message);
    }
    if (
      error.message === "Invalid email recipient" ||
      error.message === "Invalid email subject" ||
      error.message === "Email body is required" ||
      error.message === "Invalid email message"
    ) {
      ctx.fail(400, "email_invalid", error.message);
    }
    ctx.fail(502, "email_send_failed", error.message);
  }
  throw error;
}

function failEmail(ctx: RequestContext, error: unknown): never {
  if (error instanceof ServiceFailure) throw error;
  if (error instanceof Error) {
    if (error.message === "Invalid email account" || error.message === "Invalid config value") {
      ctx.fail(400, "email_invalid", error.message);
    }
    if (error.message === "Config version is stale") {
      ctx.fail(409, "email_conflict", error.message);
    }
  }
  throw error;
}
