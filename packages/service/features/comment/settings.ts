import type { Config, ConfigRecord } from "../../common/config/contracts.ts";
import { CommentConfigError, CommentValidationError } from "./errors.ts";

export const commentAuthorKinds = ["anonymous", "guest", "member"] as const;
export type CommentAuthorKind = (typeof commentAuthorKinds)[number];

export const commentMarks = ["pending", "useful", "spam"] as const;
export type CommentMark = (typeof commentMarks)[number];

export type CommentPolicy = Readonly<{
  enabled: boolean;
  allowedAuthors: readonly CommentAuthorKind[];
  allowReplies: boolean;
  allowAuthorEdit: boolean;
  allowAuthorDelete: boolean;
}>;

export type CommentQuotaSettings = Readonly<{
  windowSeconds: number;
  anonymousLimit: number;
  accountLimit: number;
}>;

export type CommentSettings = Readonly<{
  policy: CommentPolicy;
  quota: CommentQuotaSettings;
}>;

export const defaultCommentPolicy: CommentPolicy = {
  enabled: false,
  allowedAuthors: ["member"],
  allowReplies: true,
  allowAuthorEdit: true,
  allowAuthorDelete: true,
};

export const defaultCommentQuota: CommentQuotaSettings = {
  windowSeconds: 120,
  anonymousLimit: 10,
  accountLimit: 30,
};

export const defaultCommentSettings: CommentSettings = {
  policy: defaultCommentPolicy,
  quota: defaultCommentQuota,
};

const policyFields = ["enabled", "allowedAuthors", "allowReplies", "allowAuthorEdit", "allowAuthorDelete"] as const;

export function commentSettingsKey() {
  return "comment.settings";
}

export function commentTypePolicyKey(targetType: string) {
  return policyKey(`comment.policy.type.${targetType.replaceAll(".", "-")}`);
}

export function commentThreadPolicyKey(threadId: string) {
  return policyKey(`comment.policy.thread.${threadId}`);
}

export function mergeCommentPolicy(base: CommentPolicy, patch: Partial<CommentPolicy> | undefined): CommentPolicy {
  if (!patch) return base;
  return {
    enabled: patch.enabled ?? base.enabled,
    allowedAuthors: patch.allowedAuthors ?? base.allowedAuthors,
    allowReplies: patch.allowReplies ?? base.allowReplies,
    allowAuthorEdit: patch.allowAuthorEdit ?? base.allowAuthorEdit,
    allowAuthorDelete: patch.allowAuthorDelete ?? base.allowAuthorDelete,
  };
}

export async function readCommentLayers(config: Config, targetType?: string, threadId?: string) {
  const global = await readRecord(config, commentSettingsKey());
  const type = targetType ? await readRecord(config, commentTypePolicyKey(targetType)) : undefined;
  const thread = threadId ? await readRecord(config, commentThreadPolicyKey(threadId)) : undefined;
  const settings = global ? parseSettings(global.value) : defaultCommentSettings;
  const typePolicy = type ? parsePolicyPatch(type.value) : undefined;
  const threadPolicy = thread ? parsePolicyPatch(thread.value) : undefined;
  const policy = mergeCommentPolicy(mergeCommentPolicy(settings.policy, typePolicy), threadPolicy);
  return {
    global: layer(global, global ? stripSettings(global.value) : null),
    type: targetType ? layer(type, type ? typePolicy ?? null : null) : null,
    thread: threadId ? layer(thread, thread ? threadPolicy ?? null : null) : null,
    policy,
    quota: settings.quota,
  };
}

export function parsePolicyPatch(value: unknown): Partial<CommentPolicy> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CommentConfigError("Invalid comment policy");
  const row = value as Record<string, unknown>;
  const patch: { enabled?: boolean; allowedAuthors?: CommentAuthorKind[]; allowReplies?: boolean; allowAuthorEdit?: boolean; allowAuthorDelete?: boolean } = {};
  if ("enabled" in row) patch.enabled = flag(row.enabled, "enabled");
  if ("allowedAuthors" in row) patch.allowedAuthors = authors(row.allowedAuthors);
  if ("allowReplies" in row) patch.allowReplies = flag(row.allowReplies, "allowReplies");
  if ("allowAuthorEdit" in row) patch.allowAuthorEdit = flag(row.allowAuthorEdit, "allowAuthorEdit");
  if ("allowAuthorDelete" in row) patch.allowAuthorDelete = flag(row.allowAuthorDelete, "allowAuthorDelete");
  if (!policyFields.some((field) => field in row)) throw new CommentConfigError("Invalid comment policy");
  return patch;
}

export function parseSettings(value: unknown): CommentSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CommentConfigError("Invalid comment settings");
  const row = value as Record<string, unknown>;
  const policy = parsePolicyPatch({ ...defaultCommentPolicy, ...(row.policy && typeof row.policy === "object" ? row.policy : {}) });
  const quotaRow = row.quota;
  if (!quotaRow || typeof quotaRow !== "object" || Array.isArray(quotaRow)) throw new CommentConfigError("Invalid comment settings");
  const quota = quotaRow as Record<string, unknown>;
  return {
    policy: {
      enabled: policy.enabled ?? defaultCommentPolicy.enabled,
      allowedAuthors: policy.allowedAuthors ?? defaultCommentPolicy.allowedAuthors,
      allowReplies: policy.allowReplies ?? defaultCommentPolicy.allowReplies,
      allowAuthorEdit: policy.allowAuthorEdit ?? defaultCommentPolicy.allowAuthorEdit,
      allowAuthorDelete: policy.allowAuthorDelete ?? defaultCommentPolicy.allowAuthorDelete,
    },
    quota: {
      windowSeconds: positive(quota.windowSeconds, "windowSeconds", 3600),
      anonymousLimit: positive(quota.anonymousLimit, "anonymousLimit", 1000),
      accountLimit: positive(quota.accountLimit, "accountLimit", 1000),
    },
  };
}

export function assertPolicyWrite(value: unknown) {
  const patch = parsePolicyPatch(value);
  if (patch.allowedAuthors?.some((item, index) => patch.allowedAuthors?.indexOf(item) !== index)) {
    throw new CommentValidationError("Invalid allowed authors");
  }
  return patch;
}

function stripSettings(value: unknown) {
  try {
    return parseSettings(value);
  } catch (error) {
    if (error instanceof CommentConfigError) throw error;
    throw new CommentConfigError("Invalid comment settings");
  }
}

function layer(record: ConfigRecord | undefined, value: unknown) {
  return { version: record?.version ?? null, value: record ? value : null };
}

async function readRecord(config: Config, key: string) {
  const record = await config.get(key);
  if (record && record.visibility !== "private") throw new CommentConfigError("Invalid comment settings");
  return record;
}

function policyKey(key: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(key) || key.length > 240) {
    throw new CommentValidationError("Invalid comment policy key");
  }
  return key;
}

function flag(value: unknown, field: string) {
  if (typeof value !== "boolean") throw new CommentConfigError(`Invalid comment policy ${field}`);
  return value;
}

function authors(value: unknown): CommentAuthorKind[] {
  if (!Array.isArray(value)) throw new CommentConfigError("Invalid comment policy allowedAuthors");
  const list: CommentAuthorKind[] = [];
  for (const item of value) {
    if (item !== "anonymous" && item !== "guest" && item !== "member") {
      throw new CommentConfigError("Invalid comment policy allowedAuthors");
    }
    if (!list.includes(item)) list.push(item);
  }
  return list;
}

function positive(value: unknown, field: string, max: number) {
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > max) {
    throw new CommentConfigError(`Invalid comment quota ${field}`);
  }
  return value as number;
}
