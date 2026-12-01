import { SERVICE_ORIGIN } from "../../api/http/origin";
import type { Locale } from "./locale";

export type SceneTranslation = Readonly<{
  stamp: string;
  texts: Readonly<Record<string, string>>;
}>;

type CacheChange = Readonly<{ previous: string | undefined; record: SceneTranslation | null }>;

const cachePrefix = `sitenera-admin-i18n-scenes:${SERVICE_ORIGIN}:`;
const tables = new Map<Locale, Map<string, SceneTranslation | null>>();
const listeners = new Set<() => void>();
const dirty = new Map<Locale, Map<string, CacheChange>>();
let version = 0;
let activeLocale: Locale | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function table(locale: Locale) {
  let found = tables.get(locale);
  if (!found) {
    found = new Map();
    tables.set(locale, found);
  }
  return found;
}

function notify() {
  version += 1;
  for (const listener of listeners) listener();
}

function readStoredScenes(key: string) {
  const raw = localStorage.getItem(key);
  if (!raw) return;
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return;
  }
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) return;
  const result = new Map<string, SceneTranslation>();
  for (const [scene, record] of Object.entries(decoded as Record<string, SceneTranslation>)) {
    if (record && typeof record.stamp === "string" && record.texts && typeof record.texts === "object") {
      const texts = Object.fromEntries(Object.entries(record.texts).filter(([, text]) => typeof text === "string" && text.trim()));
      result.set(scene, { stamp: record.stamp, texts });
    }
  }
  return result;
}

function newerStamp(candidate: string, existing: string) {
  const candidateSeparator = candidate.indexOf(":");
  const existingSeparator = existing.indexOf(":");
  if (candidateSeparator < 0 || existingSeparator < 0) return false;
  const candidateTime = Date.parse(candidate.slice(candidateSeparator + 1));
  const existingTime = Date.parse(existing.slice(existingSeparator + 1));
  return candidateTime > existingTime
    || (candidateTime === existingTime && Number(candidate.slice(0, candidateSeparator)) > Number(existing.slice(0, existingSeparator)));
}

function persistCache(key: string, changes: ReadonlyMap<string, CacheChange>) {
  try {
    const snapshot = readStoredScenes(key);
    const saved = snapshot ?? new Map<string, SceneTranslation>();
    let changed = false;
    for (const [scene, { previous, record }] of changes) {
      const current = saved.get(scene)?.stamp;
      if (record?.stamp === current) continue;
      if (snapshot && current !== previous && (!record || current === undefined || !newerStamp(record.stamp, current))) continue;
      if (record) saved.set(scene, record);
      else saved.delete(scene);
      changed = true;
    }
    if (changed) localStorage.setItem(key, JSON.stringify(Object.fromEntries(saved)));
  } catch {
    return;
  }
}

function saveCache() {
  saveTimer = undefined;
  for (const [locale, changes] of dirty) {
    const key = cachePrefix + locale;
    const persist = () => persistCache(key, changes);
    const locks = globalThis.navigator?.locks;
    if (locks) void locks.request(key, persist).catch(persist);
    else persist();
  }
  dirty.clear();
}

export function readCache(locale: Locale) {
  let stored: ReturnType<typeof readStoredScenes>;
  try {
    stored = readStoredScenes(cachePrefix + locale);
  } catch {
    return;
  }
  if (!stored?.size) return;
  const found = table(locale);
  let changed = false;
  for (const [scene, record] of stored) {
    const current = found.get(scene);
    if (current === null || (current && !newerStamp(record.stamp, current.stamp))) continue;
    found.set(scene, record);
    changed = true;
  }
  if (changed && activeLocale === locale) notify();
}

export function readScene(locale: Locale, key: string) {
  return tables.get(locale)?.get(key) ?? undefined;
}

export function lookup(locale: Locale, key: string, id: string) {
  return activeLocale === locale ? readScene(locale, key)?.texts[id] : undefined;
}

export function setActiveLocale(locale: Locale | undefined) {
  if (activeLocale === locale) return;
  activeLocale = locale;
  notify();
}

export function applyScenes(locale: Locale, updates: Readonly<Record<string, SceneTranslation | null>>) {
  const found = table(locale);
  const changes = dirty.get(locale) ?? new Map<string, CacheChange>();
  let changed = false;
  for (const [key, incoming] of Object.entries(updates)) {
    const previous = found.get(key)?.stamp;
    if (incoming?.stamp === previous) continue;
    found.set(key, incoming);
    const pending = changes.get(key);
    changes.set(key, { previous: pending ? pending.previous : previous, record: incoming });
    changed = true;
  }
  if (!changed) return;
  dirty.set(locale, changes);
  saveTimer ??= setTimeout(saveCache, 1000);
  if (activeLocale === locale) notify();
}

export function subscribeTranslations(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getTranslationVersion() {
  return version;
}
