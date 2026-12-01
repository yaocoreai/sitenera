import { ServiceFailure } from "@platform/http/failure.ts";
import { providerConfigKey } from "../ai/service.ts";
import { opsAccessConfigKey, redactOpsConfigValue } from "../bridge/service.ts";
import { emailAccountKey } from "../email/service.ts";
import type { RequestContext } from "../route/controller.ts";
import type { ConfigRecord } from "./contracts.ts";
import { isStaleConfigError } from "./service.ts";
import { configValidator } from "./validator.ts";

const providerConfigPrefix = providerConfigKey("");

export async function getConfig(ctx: RequestContext) {
  const query = ctx.parse(configValidator.query, ctx.query, "query");
  if (credentialConfigKey(query.key)) ctx.fail(404, "config_not_found", "Config record is missing");
  const record = await (await ctx.app.config()).getPublic(query.key);
  if (!record) ctx.fail(404, "config_not_found", "Config record is missing");
  return ctx.json(presentConfigRecord(record));
}

export async function listAdminConfigs(ctx: RequestContext) {
  const query = ctx.parse(configValidator.list, ctx.query, "query");
  const config = await ctx.app.config();
  try {
    const page = await config.list({
      key: query.key,
      visibility: query.visibility,
      page: query.page,
      pageSize: query.pageSize,
    });
    return ctx.json({ ...page, items: page.items.map(presentConfigRecord) });
  } catch (error) {
    failConfig(ctx, error);
  }
}

export async function readAdminConfigOverview(ctx: RequestContext) {
  try {
    return ctx.json(await (await ctx.app.config()).overview());
  } catch (error) {
    failConfig(ctx, error);
  }
}

export async function readAdminConfig(ctx: RequestContext) {
  const query = ctx.parse(configValidator.read, ctx.query, "query");
  const config = await ctx.app.config();
  try {
    const record = await config.get(query.key);
    if (!record) ctx.fail(404, "config_not_found", "Config record is missing");
    return ctx.json(presentConfigRecord(record));
  } catch (error) {
    failConfig(ctx, error);
  }
}

export async function updateAdminConfig(ctx: RequestContext) {
  const body = ctx.parse(configValidator.update, ctx.body ?? {}, "body");
  const actor = adminActor(ctx);
  const config = await ctx.app.config();
  try {
    if (body.key.startsWith("payment.driver.")) ctx.fail(400, "config_invalid", "Use payment driver settings");
    const input = body.key === opsAccessConfigKey || credentialConfigKey(body.key)
      ? { value: body.value, visibility: "private" as const }
      : { value: body.value, visibility: body.visibility };
    const record = await config.set(body.key, input, actor);
    return ctx.json(presentConfigRecord(record));
  } catch (error) {
    failConfig(ctx, error);
  }
}

export async function deleteAdminConfig(ctx: RequestContext) {
  const body = ctx.parse(configValidator.delete, ctx.body ?? {}, "body");
  const config = await ctx.app.config();
  try {
    if (body.key.startsWith("payment.driver.")) ctx.fail(400, "config_invalid", "Use payment driver settings");
    const deleted = await config.delete(body.key, adminActor(ctx));
    if (!deleted) ctx.fail(404, "config_not_found", "Config record is missing");
    return ctx.json({ deleted: true as const });
  } catch (error) {
    failConfig(ctx, error);
  }
}

function credentialConfigKey(key: string) {
  return key.startsWith("analytics.search.serp.") || key === "analytics.search.google" || key === "analytics.search.bing"
    || key === emailAccountKey || key.startsWith(providerConfigPrefix) || key.startsWith("payment.driver.");
}

function presentConfigRecord(record: ConfigRecord): ConfigRecord {
  if (record.key.startsWith("payment.driver.")) return { ...record, value: {} };
  if (record.key !== opsAccessConfigKey) return record;
  return { ...record, value: redactOpsConfigValue(record.value) };
}

function adminActor(ctx: RequestContext) {
  const auth = ctx.state.auth;
  if (!auth || auth.audience !== "admin") {
    ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  }
  return auth.user.account ?? auth.accountId;
}

function failConfig(ctx: RequestContext, error: unknown): never {
  if (error instanceof ServiceFailure) throw error;
  if (isStaleConfigError(error)) ctx.fail(409, "config_conflict", "Config version is stale");
  if (error instanceof Error) {
    if (
      error.message === "Invalid config key" ||
      error.message === "Invalid config value" ||
      error.message === "Invalid config visibility"
    ) {
      ctx.fail(400, "config_invalid", error.message);
    }
    if (error.message === "Config version is stale") {
      ctx.fail(409, "config_conflict", error.message);
    }
  }
  throw error;
}
