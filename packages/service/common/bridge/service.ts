import { DatabaseConstraintError } from "@platform/database/error.ts";
import { readAppName } from "@platform/redis/key.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { RequestContext, RouteResult } from "../route/controller.ts";
import { openBackgroundRuntime, QueueBatchSendError, unconfirmedQueueBatchMessages } from "../queue/service.ts";
import {
  type BridgeBinaryCall,
  type BridgeCall,
  type BridgeCallStep,
  type BridgePingResult,
  type BridgeStorageObjectMeta,
  HEADER_STORAGE_META,
  isBridgePing,
} from "@platform/remote/contracts.ts";
import { decodeBridgeHeaderJson, encodeBridgeHeaderJson } from "@platform/remote/signature.ts";

export { createOpsKey, opsAccessConfigKey, opsAccessView, readOpsAccessState, redactOpsConfigValue } from "./ops-key.ts";
export type { OpsAccessState, OpsAccessView } from "./ops-key.ts";
export { rememberBridgeSigningKey } from "./middleware.ts";

const capabilityNamePattern = /^[a-z][a-zA-Z0-9]*$/;
const memberNamePattern = /^[A-Za-z][A-Za-z0-9]*$/;
const blockedMembers = new Set(["constructor", "toString", "valueOf", "toJSON", "close"]);

class BridgeCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeCallError";
  }
}

export async function executeInternalBridgeBinary(
  ctx: RequestContext,
  metaHeader: string,
  bodyBytes: Uint8Array,
): Promise<RouteResult> {
  let meta: BridgeBinaryCall;
  try {
    meta = decodeBridgeHeaderJson<BridgeBinaryCall>(metaHeader);
  } catch {
    return ctx.fail(400, "bridge_invalid_meta", "Failed to decode x-sitenera-bridge-meta header");
  }

  try {
    const args = Array.isArray(meta.args) ? [...meta.args] : [];
    if (meta.bodyArg !== undefined) {
      if (!Number.isInteger(meta.bodyArg) || meta.bodyArg < 0 || meta.bodyArg >= args.length) {
        throw new BridgeCallError("Invalid bridge binary argument");
      }
      args[meta.bodyArg] = bodyBytes;
    }
    const result = await runCapabilityCall(ctx.app, {
      capability: meta.capability,
      steps: [{ method: meta.method, args }],
    });
    if (isStorageObject(result)) {
      const storageMeta: BridgeStorageObjectMeta = {
        ...(result.body === null ? { body: null } : {}),
        ...(result.size !== undefined ? { size: result.size } : {}),
        ...(result.contentType !== undefined ? { contentType: result.contentType } : {}),
        ...(result.etag !== undefined ? { etag: result.etag } : {}),
        ...(result.checksumSha256 !== undefined
          ? { checksumSha256: result.checksumSha256 }
          : {}),
      };
      ctx.header(HEADER_STORAGE_META, encodeBridgeHeaderJson(storageMeta));
      return ctx.file(result.body ?? new Uint8Array(0), {
        status: 200,
        contentType: result.contentType || "application/octet-stream",
      });
    }
    if (result === null) return ctx.empty(204);
    return ctx.json(result === undefined ? null : result);
  } catch (error) {
    return failBridgeCall(ctx, error);
  }
}

export async function executeInternalBridgeJson(
  ctx: RequestContext,
  payload: unknown,
): Promise<RouteResult> {
  if (isBridgePing(payload)) return executeBridgePing(ctx);
  try {
    const result = await runCapabilityCall(ctx.app, payload);
    return ctx.json(result === undefined ? null : result);
  } catch (error) {
    return failBridgeCall(ctx, error);
  }
}

async function executeBridgePing(ctx: RequestContext): Promise<RouteResult> {
  const { deployment, environment } = ctx.app.platform;
  try {
    const db = await ctx.app.database();
    const result: BridgePingResult = {
      deployment,
      appName: readAppName(environment),
      publicStorageBase: ctx.app.configuration.publicStorageBase ?? null,
      databases: ["default", ...db.names],
    };
    return ctx.json(result);
  } catch (error) {
    return failBridgeCall(ctx, error);
  }
}

async function runCapabilityCall(app: RequestContext["app"], payload: unknown): Promise<unknown> {
  const call = assertBridgeCall(payload);
  if (call.capability === "queue") return runQueueCall(app, call);
  const open = (app as unknown as Record<string, unknown>)[call.capability];
  if (typeof open !== "function") {
    throw new BridgeCallError(`Unknown capability: ${call.capability}`);
  }
  let current: unknown = await open.call(app);
  for (const step of call.steps) {
    current = await runStep(current, call.capability, step);
  }
  return current;
}

async function runQueueCall(app: RequestContext["app"], call: BridgeCall): Promise<unknown> {
  const step = call.steps[0];
  if (!step || call.steps.length !== 1 || !("method" in step)) {
    throw new BridgeCallError("Invalid queue capability call");
  }
  if (step.method !== "send" && step.method !== "sendBatch") {
    throw new BridgeCallError(`Unknown capability method: queue.${step.method}`);
  }
  const runtime = await openBackgroundRuntime(app);
  const args = step.args ?? [];
  if (step.method === "send") {
    await runtime.transport.send(args[0], args[1] as { queueKey?: string; delaySeconds?: number } | undefined);
    return null;
  }
  const messages = args[0];
  if (!Array.isArray(messages) || messages.some((message) => !message || typeof message !== "object"))
    throw new BridgeCallError("Invalid queue batch");
  let confirmed = 0;
  try {
    if (runtime.transport.sendBatch) {
      await runtime.transport.sendBatch(messages);
    } else {
      for (const { body, queueKey, delaySeconds } of messages) {
        await runtime.transport.send(body, {
          ...(queueKey === undefined ? {} : { queueKey }),
          ...(delaySeconds === undefined ? {} : { delaySeconds }),
        });
        confirmed += 1;
      }
    }
  } catch (error) {
    if (!(error instanceof QueueBatchSendError) && confirmed === 0) throw error;
    const pending = new Set(unconfirmedQueueBatchMessages(error, messages.slice(confirmed)));
    const indexes = messages.flatMap((message, index) => pending.has(message) ? [index] : []);
    throw new ServiceFailure({
      status: 502,
      code: "queue_batch_unconfirmed",
      message: error instanceof Error ? error.message : String(error),
      details: { indexes },
    });
  }
  return null;
}

async function runStep(target: unknown, capability: string, step: BridgeCallStep): Promise<unknown> {
  if (target === null || target === undefined || (typeof target !== "object" && typeof target !== "function")) {
    throw new BridgeCallError(`Capability call has no target: ${capability}`);
  }
  if ("property" in step) {
    if (!memberNamePattern.test(step.property) || blockedMembers.has(step.property)) {
      throw new BridgeCallError(`Unknown capability property: ${capability}.${step.property}`);
    }
    if (!Object.hasOwn(target, step.property)) {
      throw new BridgeCallError(`Unknown capability property: ${capability}.${step.property}`);
    }
    return (target as Record<string, unknown>)[step.property];
  }
  if (!memberNamePattern.test(step.method) || blockedMembers.has(step.method)) {
    throw new BridgeCallError(`Unknown capability method: ${capability}.${step.method}`);
  }
  const fn = (target as Record<string, unknown>)[step.method];
  if (typeof fn !== "function") {
    throw new BridgeCallError(`Unknown capability method: ${capability}.${step.method}`);
  }
  const args = materializeArgs(target, step.method, step.args ?? []);
  return await fn.apply(target, args);
}

function materializeArgs(target: object, method: string, args: readonly unknown[]): unknown[] {
  if (method !== "batch" || !Array.isArray(args[0])) return [...args];
  const prepare = (target as { prepare?: unknown }).prepare;
  if (typeof prepare !== "function") return [...args];
  const statements = args[0].map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new BridgeCallError("Database batch expects statements");
    }
    const record = item as { sql?: unknown; params?: unknown };
    if (typeof record.sql !== "string" || !Array.isArray(record.params)) {
      throw new BridgeCallError("Database batch expects statements");
    }
    const statement = (prepare as (sql: string) => { bind?: (...values: unknown[]) => unknown }).call(
      target,
      record.sql,
    );
    if (!statement || typeof statement.bind !== "function") {
      throw new BridgeCallError("Database batch expects statements");
    }
    return statement.bind(...record.params);
  });
  return [statements, ...args.slice(1)];
}

function assertBridgeCall(payload: unknown): BridgeCall {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new BridgeCallError("Invalid capability call");
  }
  const call = payload as { capability?: unknown; steps?: unknown };
  if (typeof call.capability !== "string" || !capabilityNamePattern.test(call.capability)) {
    throw new BridgeCallError("Invalid capability name");
  }
  if (!Array.isArray(call.steps) || call.steps.length === 0 || call.steps.length > 8) {
    throw new BridgeCallError("Invalid capability call");
  }
  for (const step of call.steps) {
    if (!step || typeof step !== "object" || Array.isArray(step)) {
      throw new BridgeCallError("Invalid capability call");
    }
    const record = step as { method?: unknown; property?: unknown; args?: unknown };
    const hasProperty = "property" in record;
    const hasMethod = "method" in record;
    if (hasProperty === hasMethod) throw new BridgeCallError("Invalid capability call");
    if (hasProperty) {
      if (typeof record.property !== "string" || "args" in record) {
        throw new BridgeCallError("Invalid capability call");
      }
      continue;
    }
    if (typeof record.method !== "string") throw new BridgeCallError("Invalid capability call");
    if (record.args !== undefined && !Array.isArray(record.args)) {
      throw new BridgeCallError("Invalid capability arguments");
    }
  }
  return payload as BridgeCall;
}

function isStorageObject(value: unknown): value is {
  key: string;
  body: ReadableStream<Uint8Array> | null;
  size?: number;
  contentType?: string;
  etag?: string;
  checksumSha256?: string;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as { key?: unknown; body?: unknown };
  return typeof record.key === "string" && (record.body === null || record.body instanceof ReadableStream);
}

const failureCodePattern = /^[a-z][a-z0-9_]*$/;

function failBridgeCall(ctx: RequestContext, error: unknown): never {
  if (error instanceof ServiceFailure) {
    ctx.fail(
      failureStatus(error.status),
      failureCode(error.code),
      failureMessage(error.message, error.code),
      {
        name: error.name,
        ...(error.details !== undefined ? { failure: jsonClone(error.details) } : {}),
      },
    );
  }
  if (error instanceof BridgeCallError) {
    ctx.fail(400, "bridge_invalid_call", failureMessage(error.message), { name: error.name });
  }
  if (error instanceof DatabaseConstraintError) {
    ctx.fail(409, "database_constraint_error", failureMessage(error.message), {
      name: error.name,
      constraint: {
        kind: error.kind,
        ...(error.table !== undefined ? { table: error.table } : {}),
        columns: error.columns,
        ...(error.constraint !== undefined ? { constraint: error.constraint } : {}),
      },
    });
  }
  const thrown = error instanceof Error ? error : new Error(String(error));
  ctx.fail(500, "bridge_execution_error", failureMessage(thrown.message, thrown.name), {
    name: thrown.name,
    ...jsonFields(thrown),
  });
}

function failureStatus(status: number): number {
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
}

function failureCode(code: string): string {
  return failureCodePattern.test(code) ? code : "bridge_execution_error";
}

function failureMessage(message: string, fallback = "Remote bridge operation failed"): string {
  const text = message.trim();
  return text || fallback;
}

function jsonFields(error: Error): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const key of Object.keys(error)) {
    if (key === "message" || key === "stack" || key === "name") continue;
    const cloned = jsonClone((error as unknown as Record<string, unknown>)[key]);
    if (cloned !== undefined) fields[key] = cloned;
  }
  return fields;
}

function jsonClone(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return undefined;
  }
}
