import type { JsonValue } from "@platform/schema/index.ts";
import type { AI } from "../ai/contracts.ts";
import { AIAgentDisabledError, AIInvalidJsonError, AINotConfiguredError } from "../ai/service.ts";
import { translationAgent } from "./agent.ts";
import { normalizeTranslationLocale, TranslationValidationError } from "./service.ts";
import { translationSettings } from "./settings.ts";
import { translateParts } from "./parts.ts";
import { sameTranslationShape, TranslationLiteralError, TranslationShapeError, alignTranslation, protectTranslationDocument, protectTranslationLiterals } from "./shape.ts";

export type TranslationGenerateInput = Readonly<{
  sourceLocale: string;
  targetLocale: string;
  value: JsonValue;
  previous?: JsonValue;
  context?: string;
}>;

export type TranslationGenerateResult = Readonly<{
  value: JsonValue;
  synced: boolean;
}>;

type TranslationRequestOptions = { beforePart?: () => Promise<void>; signal?: AbortSignal; requireComplete?: boolean };

export async function requestTranslation(
  ai: Pick<AI, "run">,
  input: TranslationGenerateInput,
  options?: TranslationRequestOptions,
): Promise<JsonValue> {
  return translateParts(input.value, input.previous, input.context ?? "", (value, previous, context, alreadyProtected) =>
    translatePart(ai, { ...input, value, previous, context }, options, alreadyProtected));
}

async function translatePart(ai: Pick<AI, "run">, input: TranslationGenerateInput, options?: TranslationRequestOptions, alreadyProtected?: boolean) {
  const result = await runTranslationModel(ai, input, options);
  const requireComplete = alreadyProtected || options?.beforePart || options?.requireComplete;
  if (requireComplete && !sameTranslationShape(input.value, result)) throw new TranslationShapeError();
  try {
    return alignTranslation(input.value, result);
  } catch (error) {
    if (!(error instanceof TranslationLiteralError) || alreadyProtected) throw error;
    const protectedDocument = protectTranslationDocument(input.value);
    if (!protectedDocument) throw error;
    const retry = await runTranslationModel(ai, { ...input, value: protectedDocument.value, previous: undefined }, options);
    if (requireComplete && !sameTranslationShape(input.value, retry)) throw new TranslationShapeError();
    return protectedDocument.restore(retry);
  }
}

async function runTranslationModel(ai: Pick<AI, "run">, input: TranslationGenerateInput, options?: TranslationRequestOptions) {
  await options?.beforePart?.();
  const previous = previousStrings(input.value, input.previous);
  const timeout = AbortSignal.timeout(translationSettings().modelTimeoutMs);
  const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(options?.signal?.aborted ? options.signal.reason : new TranslationValidationError("Translation model timed out"));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  const result = await Promise.race([
    aborted,
    Promise.resolve().then(() => {
      signal.throwIfAborted();
      return ai.run({
        agent: translationAgent,
        signal,
        prompt: JSON.stringify({
          sourceLocale: input.sourceLocale,
          targetLocale: input.targetLocale,
          value: input.value,
          ...(input.context ? { context: input.context } : {}),
          ...(previous === undefined ? {} : { previous }),
        }),
      });
    }),
  ]).finally(() => signal.removeEventListener("abort", onAbort));
  if (result.json === undefined) throw new TranslationValidationError("Translation agent did not return JSON");
  return result.json;
}

export async function generateTranslation(
  ai: Pick<AI, "run">,
  input: TranslationGenerateInput,
): Promise<TranslationGenerateResult> {
  const sourceLocale = normalizeTranslationLocale(input.sourceLocale);
  const targetLocale = normalizeTranslationLocale(input.targetLocale);
  if (sourceLocale === targetLocale) throw new TranslationValidationError("Translation target locale matches the source");
  try {
    return {
      value: await requestTranslation(ai, {
        ...input,
        sourceLocale,
        targetLocale,
      }),
      synced: false,
    };
  } catch (error) {
    if (error instanceof AINotConfiguredError || error instanceof AIAgentDisabledError) {
      return { value: input.value, synced: true };
    }
    throw error;
  }
}

function previousStrings(source: JsonValue, previous: JsonValue | undefined): JsonValue | undefined {
  if (typeof source === "string") return typeof previous === "string" ? previous : undefined;
  if (!source || !previous || typeof source !== "object" || typeof previous !== "object") return undefined;
  if (Array.isArray(source)) {
    if (!Array.isArray(previous)) return undefined;
    const items = source.map((item, index) => previousStrings(item, previous[index]) ?? null);
    return items.some(item => item !== null) ? items : undefined;
  }
  if (Array.isArray(previous)) return undefined;
  const previousObject = previous as Readonly<Record<string, JsonValue>>;
  const entries = Object.entries(source).flatMap(([key, value]) => {
    const match = previousStrings(value, previousObject[key]);
    return match === undefined ? [] : [[key, match] as const];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export async function requestSceneTranslation(
  ai: Pick<AI, "run">,
  input: Omit<TranslationGenerateInput, "value"> & Readonly<{ value: Readonly<Record<string, string>> }>,
  options: TranslationRequestOptions & Readonly<{
    checkpoint: (texts: Readonly<Record<string, string>>) => Promise<void>;
  }>,
) {
  const entries = Object.entries(input.value);
  const previous = input.previous && typeof input.previous === "object" && !Array.isArray(input.previous)
    ? input.previous as Readonly<Record<string, JsonValue>>
    : {};
  const translations: Record<string, string> = {};
  const pending = entries.filter(([id, text]) => {
    const saved = previous[id];
    if (typeof saved !== "string") return true;
    try {
      translations[id] = alignTranslation(text, saved) as string;
      return false;
    } catch (error) {
      if (!(error instanceof TranslationShapeError)) throw error;
      return true;
    }
  });

  async function translate(batch: readonly [string, string][], split = true) {
    const protectedTexts = batch.map(([id, text]) => ({ id, ...protectTranslationLiterals(text) }));
    const value = Object.fromEntries(protectedTexts.map((item, index) => [String(index), item.text]));
    let result: JsonValue;
    try {
      result = await runTranslationModel(ai, {
        sourceLocale: input.sourceLocale,
        targetLocale: input.targetLocale,
        context: input.context,
        value,
      }, options);
    } catch (error) {
      if (!(error instanceof AIInvalidJsonError)) throw error;
      if (!split || batch.length === 1) return;
      const middle = Math.ceil(batch.length / 2);
      await translate(batch.slice(0, middle), false);
      await translate(batch.slice(middle), false);
      return;
    }
    if (!result || typeof result !== "object" || Array.isArray(result)) return;
    let changed = false;
    for (const [index, item] of protectedTexts.entries()) {
      const text = (result as Readonly<Record<string, JsonValue>>)[String(index)];
      if (typeof text !== "string") continue;
      try {
        translations[item.id] = item.restore(text);
        changed = true;
      } catch (error) {
        if (!(error instanceof TranslationShapeError)) throw error;
      }
    }
    if (changed && Object.keys(translations).length < entries.length) await options.checkpoint(translations);
  }

  for (let start = 0; start < pending.length;) {
    let end = start + 1;
    let size = pending[start]![1].length;
    while (end < pending.length && end - start < 24 && size + pending[end]![1].length <= 2400) {
      size += pending[end]![1].length;
      end += 1;
    }
    await translate(pending.slice(start, end));
    start = end;
  }
  if (Object.keys(translations).length !== entries.length) throw new TranslationShapeError();
  return translations;
}
