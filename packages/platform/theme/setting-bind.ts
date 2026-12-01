import type { ErrorPayload, PagePayload } from "./payload.ts";
import { readString } from "./refs.ts";
import { resolveTemplateExpressionValue } from "./template.ts";

export function applySettingBinds(
  payload: PagePayload | ErrorPayload,
  setting: Readonly<Record<string, unknown>>,
  binds: Readonly<Record<string, unknown>> | undefined,
) {
  if (!binds) return setting;
  const next: Record<string, unknown> = { ...setting };
  const origin = readString(payload.route?.baseUrl) || "http://localhost";
  for (const [key, raw] of Object.entries(binds)) {
    if (typeof raw !== "string" || !raw.includes("{{")) continue;
    try {
      const value = resolveTemplateExpressionValue(raw, { ...payload, setting: { value: readBindValue(setting, key) } }, origin);
      if (value !== undefined && value !== null && value !== "") writeBindValue(next, key, value);
    } catch {
      continue;
    }
  }
  return next;
}

function readBindValue(setting: Readonly<Record<string, unknown>>, key: string): unknown {
  if (Object.hasOwn(setting, key)) return setting[key];
  return readPath(setting, key.split("."));
}

function readPath(current: unknown, parts: readonly string[]): unknown {
  let cursor = current;
  for (const part of parts) {
    if (Array.isArray(cursor)) {
      const index = arrayIndexForBindId(cursor, part);
      cursor = index >= 0 ? cursor[index] : undefined;
      continue;
    }
    if (!isRecord(cursor) || !Object.hasOwn(cursor, part)) return undefined;
    cursor = cursor[part];
  }
  return cursor;
}

function writeBindValue(setting: Record<string, unknown>, key: string, value: unknown) {
  if (Object.hasOwn(setting, key)) {
    setting[key] = value;
    return;
  }
  const parts = key.split(".");
  if (parts.length > 1 && writePath(setting, parts, value)) return;
  const head = parts[0];
  if (parts.length > 1 && head && (Array.isArray(setting[head]) || isRecord(setting[head]))) return;
  setting[key] = value;
}

function writePath(root: Record<string, unknown>, parts: readonly string[], value: unknown) {
  const parentParts = parts.slice(0, -1);
  if (!pathParentExists(root, parentParts)) return false;
  const parent = clonePath(root, parentParts);
  if (!parent) return false;
  parent[parts[parts.length - 1] ?? ""] = value;
  return true;
}

function pathParentExists(current: unknown, parts: readonly string[]) {
  let cursor = current;
  for (const part of parts) {
    if (Array.isArray(cursor)) {
      const index = arrayIndexForBindId(cursor, part);
      if (index < 0) return false;
      cursor = cursor[index];
      continue;
    }
    if (!isRecord(cursor) || !Object.hasOwn(cursor, part)) return false;
    cursor = cursor[part];
  }
  return isRecord(cursor);
}

function arrayIndexForBindId(items: readonly unknown[], part: string) {
  return assignedArrayIds(items).indexOf(part);
}

/** Same ordinals as the setting form: keep unique 1, 2, 3… and assign the rest. */
function assignedArrayIds(items: readonly unknown[]) {
  const assigned: string[] = [];
  return items.map((item, index) => {
    const rawId = isRecord(item) ? item.id : undefined;
    const candidateId = isOrdinalId(rawId) ? rawId : undefined;
    const taken = !candidateId || assigned.includes(candidateId);
    const reserved = items.slice(index + 1).flatMap((other) => {
      const otherId = isRecord(other) ? other.id : undefined;
      return isOrdinalId(otherId) ? [otherId] : [];
    });
    const id = !taken && candidateId ? candidateId : nextOrdinalId([...assigned, ...reserved]);
    assigned.push(id);
    return id;
  });
}

function nextOrdinalId(ids: readonly string[]) {
  const used = new Set(ids);
  let max = 0;
  for (const id of used) max = Math.max(max, Number(id));
  let next = max + 1;
  while (used.has(String(next))) next += 1;
  return String(next);
}

function isOrdinalId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d*$/.test(value);
}

function clonePath(root: Record<string, unknown>, parts: readonly string[]) {
  let cursor: unknown = root;
  for (const part of parts) {
    if (Array.isArray(cursor)) {
      const index = arrayIndexForBindId(cursor, part);
      const item = cursor[index];
      if (!isRecord(item)) return undefined;
      const copy = { ...item };
      cursor[index] = copy;
      cursor = copy;
      continue;
    }
    if (!isRecord(cursor)) return undefined;
    const child = cursor[part];
    if (Array.isArray(child)) {
      const copy = child.map((item) => isRecord(item) ? { ...item } : item);
      cursor[part] = copy;
      cursor = copy;
      continue;
    }
    if (!isRecord(child)) return undefined;
    const copy = { ...child };
    cursor[part] = copy;
    cursor = copy;
  }
  return isRecord(cursor) ? cursor : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
