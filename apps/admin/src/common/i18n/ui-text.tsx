import { Children, createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { toast } from "sonner";

import { HttpError } from "@admin/api/http/error";
import { translationApi } from "@admin/api/modules/translation";
import { t } from "./text";
import { overlayUiMessage } from "./ui-message";
import { useLocale, useT } from "./react";

const textLimit = 1000;
const textLength = 2000;

type UiTextValue = Readonly<{
  sources: ReadonlySet<string>;
  translations: ReadonlyMap<string, string>;
}>;

const UiTextContext = createContext<UiTextValue | null>(null);
const ExactUiTextContext = createContext<UiTextValue | null>(null);
type UiTextRecord = Readonly<{ value: string | null; sequence: number }>;
const memory = new Map<string, Map<string, UiTextRecord>>();
const versions = new Map<string, number>();
const listeners = new Set<() => void>();
const inflight = new Map<string, UiTranslationFlight>();
const pollMs = 1000;
const refreshMs = 60_000;
let nextSequence = 0;
let lastUiError = "";
let lastUiErrorAt = 0;

function normalizeUiTexts(texts: readonly string[]) {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const value of texts) {
    const text = value.trim();
    if (!text || text.length > textLength || seen.has(text)) continue;
    seen.add(text);
    list.push(text);
  }
  return list;
}

function cachedUiTexts(locale: string, texts: readonly string[]) {
  const known = memory.get(locale);
  const map = new Map<string, string>();
  if (!known) return map;
  for (const text of texts) {
    const value = known.get(text)?.value;
    if (value != null) map.set(text, value);
  }
  return map;
}

function subscribeUiTexts(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function useUiTextSurface(texts: readonly string[]) {
  const locale = useLocale();
  const key = JSON.stringify(normalizeUiTexts(texts));
  const list = useMemo(() => JSON.parse(key) as string[], [key]);
  const sources = useMemo(() => new Set(list), [list]);
  const readVersion = useCallback(() => versions.get(locale) ?? 0, [locale]);
  const version = useSyncExternalStore(subscribeUiTexts, readVersion, readVersion);
  const translations = useMemo(() => cachedUiTexts(locale, list), [locale, list, version]);

  useEffect(() => {
    if (locale === "en" || list.length === 0) return;
    let active = true;
    let revalidateAfterTask = false;
    let task: ReturnType<typeof requestUiTexts> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pause = () => {
      clearTimeout(timer);
      task?.stop();
      task = undefined;
      revalidateAfterTask = false;
    };
    const refresh = (revalidate = false) => {
      if (document.hidden || globalThis.navigator?.onLine === false) return;
      if (task) {
        revalidateAfterTask ||= revalidate;
        return;
      }
      clearTimeout(timer);
      const known = memory.get(locale);
      const requested = revalidate ? list : list.filter((text) => !known?.get(text)?.value);
      if (!requested.length) return;
      const request = requestUiTexts(locale, requested);
      task = request;
      void request.done.then(() => {
        if (!active || task !== request) return;
        request.stop();
        task = undefined;
        if (revalidateAfterTask) {
          revalidateAfterTask = false;
          refresh(true);
          return;
        }
        if (list.some((text) => !memory.get(locale)?.get(text)?.value)) timer = setTimeout(refresh, refreshMs);
      });
    };
    const revalidate = () => refresh(true);
    revalidate();
    document.addEventListener("visibilitychange", revalidate);
    window.addEventListener("focus", revalidate);
    window.addEventListener("online", revalidate);
    window.addEventListener("offline", pause);
    return () => {
      active = false;
      pause();
      document.removeEventListener("visibilitychange", revalidate);
      window.removeEventListener("focus", revalidate);
      window.removeEventListener("online", revalidate);
      window.removeEventListener("offline", pause);
    };
  }, [list, locale]);

  return useMemo(() => ({ sources, translations }), [sources, translations]);
}

export function UiTextProvider({
  texts,
  children,
}: Readonly<{ texts: readonly string[]; children: ReactNode }>) {
  const value = useUiTextSurface(texts);
  return <UiTextContext.Provider value={value}>{children}</UiTextContext.Provider>;
}

export function ExactUiTextProvider({
  texts,
  pending = false,
  children,
}: Readonly<{ texts: readonly string[]; pending?: boolean; children: ReactNode }>) {
  const value = useUiTextSurface(pending ? [] : texts);
  return <ExactUiTextContext.Provider value={pending ? null : value}>{children}</ExactUiTextContext.Provider>;
}

export function useUiTextSources() {
  return useContext(UiTextContext)?.sources ?? null;
}

export function useUiText() {
  const surface = useContext(UiTextContext);
  const translate = useT();
  return (value: string) => resolveUiLabel(value, surface, translate);
}

export function useExactUiText() {
  const surface = useContext(ExactUiTextContext);
  useLocale();
  return useCallback((value: string) => surface ? resolveUiLabel(value, surface) : value, [surface]);
}

export function useThemeSourceLabel() {
  const surface = useContext(ExactUiTextContext);
  useLocale();
  return useCallback((value: string) => {
    const text = value.trim();
    if (!text || !surface?.sources.has(text)) return undefined;
    return resolveUiLabel(value, surface);
  }, [surface]);
}

export function useUiLabel() {
  const uiText = useUiText();
  const exact = useExactUiText();
  const exactSurface = useContext(ExactUiTextContext);
  return (value: string) => {
    const text = value.trim();
    if (text && exactSurface?.sources.has(text)) return exact(value);
    return uiText(value);
  };
}

export function useUiMessage(message: string) {
  const surface = useContext(UiTextContext);
  const translate = useT();
  if (surface?.sources.has(message.trim())) return resolveUiLabel(message, surface);
  return overlayUiMessage(translate(message), surface);
}

export function useUiNode(node: ReactNode): ReactNode {
  const resolve = useUiText();
  return renderUiNode(node, resolve);
}

function resolveUiLabel(value: string, surface: UiTextValue | null, translate = t) {
  const text = value.trim();
  if (!text) return value;
  if (!surface?.sources.has(text)) return translate(value);
  const translated = surface.translations.get(text);
  if (!translated || translated === text) return value;
  return value.replace(text, () => translated);
}

function renderUiNode(node: ReactNode, resolve: (value: string) => string): ReactNode {
  if (typeof node === "string") return node.trim() ? resolve(node) : node;
  if (typeof node === "number") return node;
  if (Array.isArray(node)) return Children.map(node, (child) => renderUiNode(child, resolve));
  return node;
}

type UiTranslationFlight = Readonly<{
  done: Promise<void>;
  retain: () => () => void;
}>;

function requestUiTexts(locale: string, texts: readonly string[]) {
  const id = JSON.stringify([locale, [...texts].sort()]);
  const current = inflight.get(id);
  if (current) return { done: current.done, stop: current.retain() };

  const abort = new AbortController();
  let consumers = 0;
  const done = fetchUiTexts(locale, texts, abort.signal).finally(() => {
    if (inflight.get(id) === flight) inflight.delete(id);
  });
  const flight: UiTranslationFlight = {
    done,
    retain() {
      consumers += 1;
      return () => {
        consumers -= 1;
        if (consumers > 0) return;
        if (inflight.get(id) === flight) inflight.delete(id);
        abort.abort();
      };
    },
  };
  inflight.set(id, flight);
  return { done, stop: flight.retain() };
}

function applyUiTranslations(
  locale: string,
  incoming: Record<string, string>,
  requested: readonly string[],
  sequence: number,
  waiting?: ReadonlySet<string>,
) {
  const known = memory.get(locale) ?? new Map<string, UiTextRecord>();
  memory.set(locale, known);
  let changed = false;
  for (const text of requested) {
    const previous = known.get(text);
    if (previous && previous.sequence > sequence) continue;
    const received = Object.hasOwn(incoming, text) ? incoming[text] : undefined;
    const value = typeof received === "string" && received.trim() ? received : null;
    if (value === null && (!waiting || waiting.has(text))) continue;
    if ((previous?.value ?? null) !== value) changed = true;
    known.set(text, { value, sequence });
  }
  if (!changed) return;
  versions.set(locale, (versions.get(locale) ?? 0) + 1);
  for (const listener of listeners) listener();
}

function missingUiTexts(locale: string, texts: readonly string[]) {
  const known = memory.get(locale);
  return texts.filter((text) => !known?.get(text)?.value);
}

async function readUiTextBatch(locale: string, texts: readonly string[], signal: AbortSignal, follow: boolean) {
  if (signal.aborted) return;
  if (!texts.length) return [];
  const sequence = ++nextSequence;
  try {
    const result = await translationApi.ui({ locale, texts, ...(follow ? { follow: true } : {}) }, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    });
    if (signal.aborted) return;
    const waiting = new Set(result.pending);
    applyUiTranslations(locale, result.translations, texts, sequence, waiting);
    return texts.filter((text) => waiting.has(text));
  } catch (error) {
    if (signal.aborted) return;
    applyUiTranslations(locale, translationsFromError(error), texts, sequence);
    reportUiTranslationError(error);
  }
}

async function pollUiTextBatch(locale: string, texts: readonly string[], signal: AbortSignal) {
  let pending = texts;
  let delay = pollMs;
  while (!signal.aborted && pending.length > 0) {
    await waitForUiTranslation(delay, signal);
    pending = (await readUiTextBatch(locale, pending, signal, true)) ?? [];
    delay = Math.min(Math.round(delay * 1.5), 15_000);
  }
}

async function fetchUiTexts(locale: string, texts: readonly string[], signal: AbortSignal) {
  const chunks: string[][] = [];
  for (let index = 0; index < texts.length; index += textLimit) chunks.push(texts.slice(index, index + textLimit));
  await Promise.all(chunks.map(async (part) => {
    const waiting = await readUiTextBatch(locale, part, signal, true);
    if (!waiting || signal.aborted) return;
    const registered = new Set(waiting);
    const unregistered = missingUiTexts(locale, part).filter((text) => !registered.has(text));
    await Promise.all([
      pollUiTextBatch(locale, waiting, signal),
      readUiTextBatch(locale, unregistered, signal, false).then((pending) => pollUiTextBatch(locale, pending ?? [], signal)),
    ]);
  }));
}

function waitForUiTranslation(delay: number, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, delay);
    signal.addEventListener("abort", finish, { once: true });
  });
}

function translationsFromError(error: unknown) {
  if (!(error instanceof HttpError) || !error.details || typeof error.details !== "object" || Array.isArray(error.details)) return {};
  const value = (error.details as { translations?: unknown }).translations;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

function reportUiTranslationError(error: unknown) {
  const message = error instanceof Error && error.message.trim() ? error.message.trim() : "UI translation failed";
  const now = Date.now();
  if (message === lastUiError && now - lastUiErrorAt <= refreshMs) return;
  lastUiError = message;
  lastUiErrorAt = now;
  toast.error(t(message));
}
