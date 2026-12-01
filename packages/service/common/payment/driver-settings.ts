import { isStaleConfigError } from "../config/service.ts";
import { isDatabaseConstraintError } from "../database/error.ts";
import type { Config } from "../config/contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { PaymentDriverDefinition } from "./registry.ts";
import { PaymentUnsupportedError } from "./driver-capabilities.ts";
import type { PaymentCapabilities } from "./contracts.ts";

export type PaymentDriverField = Readonly<{
  key: string;
  label: string;
  type: "text" | "secret" | "switch" | "select";
  group: "connection" | "credentials";
  placeholder?: string;
  options?: readonly Readonly<{ value: string; label: string }>[];
}>;

export type PaymentDriverSettings = Readonly<{
  key: string;
  label: string;
  capabilities: PaymentCapabilities;
  webhook: boolean;
  webhookPath?: string;
  fields: readonly PaymentDriverField[];
  values: Readonly<Record<string, string | boolean>>;
  secretsSet: readonly string[];
  version: number;
}>;

export function validateDriverFields(fields: readonly PaymentDriverField[]) {
  const keys = new Set<string>();
  for (const field of fields) {
    if (!field || !/^[a-z][a-zA-Z0-9_]{0,63}$/.test(field.key) || keys.has(field.key) ||
      typeof field.label !== "string" || !field.label || !["text", "secret", "switch", "select"].includes(field.type) ||
      !["connection", "credentials"].includes(field.group)) throw new TypeError("Invalid payment driver field");
    keys.add(field.key);
    if (field.type === "select" && (!Array.isArray(field.options) || !field.options.length || field.options.some((option) =>
      !option || typeof option.value !== "string" || !option.value || typeof option.label !== "string" || !option.label))) throw new TypeError("Invalid payment driver options");
    if (field.type !== "select" && field.options !== undefined) throw new TypeError("Invalid payment driver options");
  }
}

export async function describePaymentDrivers(config: Config, definitions: readonly PaymentDriverDefinition[]): Promise<readonly PaymentDriverSettings[]> {
  return Promise.all(definitions.map(async (definition) => {
    const record = await config.get(`payment.driver.${definition.key}`);
    const stored = record?.value;
    const value = stored && typeof stored === "object" && !Array.isArray(stored) ? stored as Readonly<Record<string, unknown>> : {};
    const fields = definition.settings?.fields ?? [];
    const values: Record<string, string | boolean> = {};
    const secretsSet: string[] = [];
    for (const field of fields) {
      if (field.type === "secret") {
        if (typeof value[field.key] === "string" && value[field.key]) secretsSet.push(field.key);
      } else if (field.type === "switch") values[field.key] = value[field.key] === true;
      else if (typeof value[field.key] === "string") values[field.key] = value[field.key] as string;
    }
    return { key: definition.key, label: definition.settings?.label ?? definition.key, capabilities: definition.capabilities, webhook: Boolean(definition.webhook),
      ...(definition.webhook ? { webhookPath: definition.webhook.path ?? `/_/public/payment/webhook?driver=${encodeURIComponent(definition.key)}` } : {}), fields, values, secretsSet, version: record?.version ?? 0 };
  }));
}

export async function updatePaymentDriverSettings(deps: Readonly<{ config: Config; database: Database; definitions: readonly PaymentDriverDefinition[] }>, input: Readonly<{ driver: string; values: unknown; version: number; actor: string }>): Promise<void> {
  const definition = deps.definitions.find((item) => item.key === input.driver);
  if (!definition?.settings) throw new PaymentUnsupportedError("driver settings");
  if (!input.values || typeof input.values !== "object" || Array.isArray(input.values)) throw new TypeError("Invalid payment driver settings");
  const values = input.values as Readonly<Record<string, unknown>>;
  const fields = new Map(definition.settings.fields.map((field) => [field.key, field]));
  const record = await deps.config.get(`payment.driver.${definition.key}`);
  const previous = record?.value;
  const merged: Record<string, unknown> = previous && typeof previous === "object" && !Array.isArray(previous) ? { ...previous } : {};
  for (const [key, value] of Object.entries(values)) {
    const field = fields.get(key);
    if (!field) throw new TypeError("Invalid payment driver settings");
    if (field.type === "secret" && (value === null || value === "")) { if (value === null) delete merged[key]; continue; }
    if (field.type === "switch" ? typeof value !== "boolean" : typeof value !== "string" || value.length > 4096) throw new TypeError("Invalid payment driver settings");
    if (field.type === "select" && !field.options?.some((option) => option.value === value)) throw new TypeError("Invalid payment driver settings");
    merged[key] = value;
  }
  const plan = await deps.config.prepareSet(`payment.driver.${definition.key}`, { value: merged, visibility: "private" }, input.actor, input.version);
  try { await plan.complete(await deps.database.batch(plan.statements)); }
  catch (error) {
    if (isStaleConfigError(error) || isDatabaseConstraintError(error, "unique", "config_records")) throw new Error("Config version is stale");
    throw error;
  }
}
