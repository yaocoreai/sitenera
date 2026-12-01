import { translationApi, type TranslationWorkState } from "@admin/api/modules/translation";

import type { Locale } from "./locale";
import { loadManifest, type SceneManifest } from "./manifest";
import { applyScenes, readCache, readScene, setActiveLocale } from "./store";

type SyncStatus = "idle" | "syncing" | "pending" | "failed" | "retrying" | "unavailable" | "offline";
type ManifestEntry = [string, SceneManifest[string]];
type CatalogRead = Readonly<{ abort: AbortController; background: boolean; pages: readonly string[] }>;
type CatalogSync = {
  locale: Locale;
  abort: AbortController;
  states: Map<string, TranslationWorkState>;
  changedSources: Set<string>;
  catalogRetries: Map<string, number>;
  priorityChecks: Set<string>;
  submitRetryAt: number;
  catalogRead?: CatalogRead;
  wakePriority?: () => void;
  timer?: ReturnType<typeof setTimeout>;
  running: boolean;
  refreshAfterRun: boolean;
  checkedAt: number;
  delay: number;
};

const catalogBatchSize = 80;
const submitBatchSize = 25;
const refreshMs = 120_000;
const initialPollMs = 2_000;
const maxPollMs = 30_000;
const listeners = new Set<() => void>();
let active: CatalogSync | undefined;
let status: SyncStatus = "idle";
const visibleScenes = new Set<string>();

function interruptCatalogRead(sync: CatalogSync) {
  const read = sync.catalogRead;
  if (read && (read.background || (read.pages.length > 0 && !read.pages.some((page) => visibleScenes.has(page))))) {
    read.abort.abort();
  }
}

export function prioritizeTranslationScene(key: string) {
  visibleScenes.add(key);
  const sync = active;
  if (sync && !document.hidden && !isOffline()) {
    sync.priorityChecks.add(key);
    interruptCatalogRead(sync);
    sync.wakePriority?.();
    if (!sync.running) void update(sync);
  }
  return () => {
    visibleScenes.delete(key);
    const sync = active;
    if (sync) {
      sync.priorityChecks.delete(key);
      if (sync.priorityChecks.size) interruptCatalogRead(sync);
    }
  };
}

function belongsToPage(key: string, page: string) {
  const owner = page.split(".pages.")[0];
  return key === page || Boolean(owner && key.startsWith(owner + "."));
}

function scenePriority(key: string) {
  if (key.startsWith("admin-ui.common.shell.") || key.startsWith("admin-ui.app.")) return 0;
  if (visibleScenes.has(key)) return 1;
  for (const visible of visibleScenes) {
    if (belongsToPage(key, visible)) return 2;
  }
  return 3;
}

export function readSyncStatus() {
  return status;
}

export function subscribeSyncStatus(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setStatus(next: SyncStatus) {
  if (status === next) return;
  status = next;
  for (const listener of listeners) listener();
}

function missingTranslation(locale: Locale, [key, scene]: ManifestEntry) {
  const record = readScene(locale, key);
  return Object.keys(scene.texts).some((id) => !record?.texts[id]);
}

function canPollTranslation(sync: CatalogSync, scene: ManifestEntry) {
  const state = sync.states.get(scene[0]);
  return state !== undefined && state !== "failed" && missingTranslation(sync.locale, scene);
}

function requestSignal(sync: CatalogSync, interrupted?: AbortSignal) {
  const signals = [sync.abort.signal, AbortSignal.timeout(20_000)];
  if (interrupted) signals.push(interrupted);
  return AbortSignal.any(signals);
}

function isOffline() {
  return globalThis.navigator?.onLine === false;
}

async function readScenes(sync: CatalogSync, scenes: readonly ManifestEntry[], interrupted?: AbortSignal) {
  if (!scenes.length) return;
  const { locale } = sync;
  const batch = scenes.map(([key, { checksum, context }]) => {
    const stamp = readScene(locale, key)?.stamp;
    return stamp === undefined ? { key, checksum, context } : { key, checksum, context, stamp };
  });
  const signal = requestSignal(sync, interrupted);
  const result = await translationApi.catalog({ locale, scenes: batch }, { signal });
  signal.throwIfAborted();
  applyScenes(locale, result.updates);
  const changed = new Set(result.changedSources);
  for (const { key } of batch) {
    if (changed.has(key)) sync.changedSources.add(key);
    else sync.changedSources.delete(key);
    const state = result.states[key];
    if (state) sync.states.set(key, state);
    else sync.states.delete(key);
  }
}

async function submitScenes(sync: CatalogSync, scenes: readonly ManifestEntry[]) {
  if (scenes.length === 0) return;
  await translationApi.scenes({
    locale: sync.locale,
    scenes: scenes.map(([key, scene]) => ({ key, context: scene.context, texts: scene.texts })),
  }, { signal: requestSignal(sync) });
  sync.abort.signal.throwIfAborted();
  for (const [key] of scenes) {
    sync.changedSources.delete(key);
    sync.states.set(key, "queued");
  }
}

async function update(sync: CatalogSync) {
  if (sync.running || sync.abort.signal.aborted || document.hidden) return;
  clearTimeout(sync.timer);
  sync.running = true;
  let nextCheckMs = refreshMs;
  try {
    const manifest = await loadManifest();
    const entries = Object.entries(manifest);
    sync.abort.signal.throwIfAborted();
    const now = Date.now();
    const full = now - sync.checkedAt >= refreshMs;
    if (full) readCache(sync.locale);
    setActiveLocale(sync.locale);
    if (isOffline()) {
      setStatus("offline");
      return;
    }
    if (full || sync.submitRetryAt <= now) sync.submitRetryAt = 0;
    const reportRetry = () => setStatus(sync.catalogRetries.size === entries.length ? "unavailable" : "retrying");
    const remaining = new Map(entries);
    const scheduled = new Set<string>();
    let submissions = Promise.resolve();
    let foregroundDelay = sync.delay;
    let available = sync.submitRetryAt ? 0 : submitBatchSize;
    let admitting = false;
    const foregroundScenes = () => {
      if (sync.abort.signal.aborted || document.hidden || isOffline()) return [];
      return entries.filter((scene) => scenePriority(scene[0]) <= 1 && canPollTranslation(sync, scene));
    };
    const takeForegroundPoll = () => {
      foregroundDelay = Math.min(Math.round(foregroundDelay * 1.5), maxPollMs);
      const now = Date.now();
      return foregroundScenes().filter(([key]) => (sync.catalogRetries.get(key) ?? 0) <= now);
    };
    const checkCatalog = async (requested: ManifestEntry[], signal?: AbortSignal) => {
      try {
        await readScenes(sync, requested, signal);
        sync.abort.signal.throwIfAborted();
        for (const [key] of requested) sync.catalogRetries.delete(key);
        if (requested.length && status === "unavailable" && sync.catalogRetries.size < entries.length) {
          if (sync.catalogRetries.size || sync.submitRetryAt) reportRetry();
          else setStatus("syncing");
        }
      } catch {
        if (sync.abort.signal.aborted || signal?.aborted) return false;
        const retryAt = Date.now() + maxPollMs;
        for (const [key] of requested) sync.catalogRetries.set(key, retryAt);
        reportRetry();
      }
      return true;
    };
    const pollDuringBackgroundRead = async (pending: Promise<boolean>, signal: AbortSignal) => {
      let finished = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let poll = Promise.resolve();
      const schedule = () => {
        if (finished || signal.aborted || !foregroundScenes().length) return;
        timer = setTimeout(() => {
          if (signal.aborted) return;
          const requested = takeForegroundPoll().slice(0, catalogBatchSize);
          poll = checkCatalog(requested, signal).then(schedule);
        }, foregroundDelay);
      };
      schedule();
      try {
        return await pending;
      } finally {
        finished = true;
        clearTimeout(timer);
        await poll;
      }
    };
    for (;;) {
      if (!remaining.size && !sync.priorityChecks.size) {
        let poll: ReturnType<typeof setTimeout> | undefined;
        const priority = new Promise<false>((resolve) => {
          sync.wakePriority = () => resolve(false);
          if (scheduled.size && foregroundScenes().length) {
            poll = setTimeout(() => {
              for (const [key] of takeForegroundPoll()) sync.priorityChecks.add(key);
              resolve(false);
            }, foregroundDelay);
          }
        });
        const registrationFinished = await Promise.race([submissions.then(() => true), priority]);
        clearTimeout(poll);
        sync.wakePriority = undefined;
        sync.abort.signal.throwIfAborted();
        if (registrationFinished && !sync.priorityChecks.size) break;
        continue;
      }
      for (const key of sync.priorityChecks) {
        if (Object.hasOwn(manifest, key)) remaining.set(key, manifest[key]!);
        else sync.priorityChecks.delete(key);
      }
      const ordered = [...remaining].sort(([left], [right]) => scenePriority(left) - scenePriority(right));
      const backgroundStart = ordered.findIndex(([key]) => scenePriority(key) === 3);
      const count = backgroundStart > 0 ? Math.min(backgroundStart, catalogBatchSize) : catalogBatchSize;
      const batch = ordered.slice(0, count);
      for (const [key] of batch) remaining.delete(key);
      const requested = full ? batch : batch.filter((scene) => {
        const [key] = scene;
        if (sync.priorityChecks.has(key)) return true;
        const retryAt = sync.catalogRetries.get(key);
        return retryAt === undefined
          ? canPollTranslation(sync, scene)
          : retryAt <= now;
      });
      for (const [key] of requested) sync.priorityChecks.delete(key);
      const read = requested[0] ? {
        abort: new AbortController(),
        background: scenePriority(requested[0][0]) === 3,
        pages: [...visibleScenes].filter((page) => requested.some(([key]) => belongsToPage(key, page))),
      } : undefined;
      sync.catalogRead = read;
      try {
        const pending = checkCatalog(requested, read?.abort.signal);
        const completed = read?.background ? await pollDuringBackgroundRead(pending, read.abort.signal) : await pending;
        sync.abort.signal.throwIfAborted();
        if (!completed) {
          for (const [key, entry] of batch) remaining.set(key, entry);
          continue;
        }
      } finally {
        sync.catalogRead = undefined;
      }

      const unsubmitted = batch.filter((scene) => {
        const [key] = scene;
        if (sync.catalogRetries.has(key) || scheduled.has(key)) return false;
        return sync.changedSources.has(key) || (!sync.states.has(key) && missingTranslation(sync.locale, scene));
      });
      admitting ||= unsubmitted.length > available;
      const next = unsubmitted.slice(0, available);
      available -= next.length;
      if (next.length) {
        for (const [key] of next) scheduled.add(key);
        submissions = submissions.then(async () => {
          if (!sync.abort.signal.aborted) await submitScenes(sync, next);
        }).catch(() => {
          if (sync.abort.signal.aborted) return;
          sync.submitRetryAt = Date.now() + maxPollMs;
          reportRetry();
        });
      }
    }
    if (full) sync.checkedAt = Date.now();
    const missing = entries.filter((scene) => missingTranslation(sync.locale, scene));
    const canAdmit = admitting && !sync.submitRetryAt;
    const waiting = canAdmit || missing.some(([key]) => {
      const state = sync.states.get(key);
      return !sync.catalogRetries.has(key) && state !== "failed" && (state !== undefined || !sync.submitRetryAt);
    });
    if (waiting) {
      nextCheckMs = canAdmit ? initialPollMs : sync.delay;
      sync.delay = Math.min(Math.round(sync.delay * 1.5), maxPollMs);
    } else {
      sync.delay = initialPollMs;
    }
    const retryAt = Math.min(sync.submitRetryAt || Infinity, ...sync.catalogRetries.values());
    if (Number.isFinite(retryAt)) {
      reportRetry();
      nextCheckMs = Math.min(nextCheckMs, Math.max(0, retryAt - Date.now()));
    } else {
      setStatus(waiting ? "pending" : missing.length ? "failed" : "idle");
    }
  } catch {
    if (!sync.abort.signal.aborted) {
      setStatus(isOffline() ? "offline" : "unavailable");
      nextCheckMs = maxPollMs;
    }
  } finally {
    sync.running = false;
    if (!sync.abort.signal.aborted && !document.hidden && !isOffline()) {
      const refresh = sync.refreshAfterRun;
      sync.refreshAfterRun = false;
      if (refresh) sync.checkedAt = 0;
      sync.timer = setTimeout(() => void update(sync), refresh || sync.priorityChecks.size ? 0 : nextCheckMs);
    }
  }
}

export function refreshTranslationSync() {
  if (!active || document.hidden) return;
  active.checkedAt = 0;
  if (active.running) active.refreshAfterRun = true;
  else void update(active);
}

export function syncTranslations(locale: Locale | undefined) {
  if (active) {
    clearTimeout(active.timer);
    active.abort.abort();
    active.wakePriority?.();
    active = undefined;
  }
  if (!locale || locale === "en") {
    setActiveLocale(undefined);
    setStatus("idle");
    return;
  }
  setStatus(isOffline() ? "offline" : "syncing");
  active = {
    locale,
    abort: new AbortController(),
    states: new Map(),
    changedSources: new Set(),
    catalogRetries: new Map(),
    priorityChecks: new Set(),
    submitRetryAt: 0,
    running: false,
    refreshAfterRun: false,
    checkedAt: 0,
    delay: initialPollMs,
  };
  void update(active);
}
