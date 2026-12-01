import { AIAgentDisabledError, AIError, AINotConfiguredError, AIProviderDisabledError } from "../ai/service.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { RequestContext } from "../route/controller.ts";
import { adminSceneGroup, adminUiGroup, legacyAdminUiGroup } from "./admin-scenes.ts";
import type { Translation } from "./contracts.ts";
import type { TranslationWorkState } from "./work.ts";
import { generateTranslation } from "./generate.ts";
import {
  assertTranslationAvailable,
  uiTranslationErrorMessage,
} from "./ui.ts";
import {
  normalizeTranslationLocale,
  readCurrentTranslationRecords,
  TranslationConflictError,
  TranslationValidationError,
} from "./service.ts";
import { TranslationShapeError } from "./shape.ts";
import { translationValidator } from "./validator.ts";

export const uiGroupKey = adminUiGroup;
export const uiSourceLocale = "en";
export const sceneGroupKey = adminSceneGroup;
const sceneTextLimit = 1000;
const uiContext = "User interface labels and messages";
const uiTextLimit = 1000;
const uiTextLength = 2000;

export async function uiKey(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `admin.ui.${hex}`;
}

function uniqueUiTexts(texts: readonly string[]) {
  if (texts.length > uiTextLimit) throw new TranslationValidationError("Too many UI texts");
  const seen = new Set<string>();
  const list: string[] = [];
  for (const value of texts) {
    const text = value.trim();
    if (!text || text.length > uiTextLength || seen.has(text)) continue;
    seen.add(text);
    list.push(text);
  }
  return list;
}

export async function collectUiTexts(
  translation: Pick<Translation, "getMany">,
  input: Readonly<{ locale: string; texts: readonly string[] }>,
) {
  const locale = normalizeTranslationLocale(input.locale);
  const texts = uniqueUiTexts(input.texts);
  if (locale === uiSourceLocale || texts.length === 0) return { locale, translations: {} as Record<string, string>, missing: [] as string[], keys: [] as string[] };
  const keys = await Promise.all(texts.map((text) => uiKey(text)));
  const records = await translation.getMany(keys, locale);
  const translations: [string, string][] = [];
  const missing: string[] = [];
  const missingKeys: string[] = [];
  texts.forEach((text, index) => {
    const value = records[index]?.value;
    if (typeof value === "string" && value.trim()) translations.push([text, value]);
    else { missing.push(text); missingKeys.push(keys[index]!); }
  });
  return { locale, translations: Object.fromEntries(translations), missing, keys: missingKeys };
}

export async function ensureUiGroupLocale(database: Database, locale: string, groupKey = uiGroupKey) {
  const now = new Date().toISOString();
  const db = orm(database);
  await db
    .table("translation_groups")
    .insertValues(["group_key", "source_locale", "updated_at"], "(?, ?, ?)", groupKey, uiSourceLocale, now)
    .onConflictRaw("(group_key) do update set source_locale = coalesce(translation_groups.source_locale, excluded.source_locale), updated_at = excluded.updated_at")
    .run();
  await db
    .table("translation_group_locales")
    .insertValues(["group_key", "locale"], "(?, ?)", groupKey, locale)
    .onConflictRaw("(group_key, locale) do update set removed_at = null")
    .run();
}

export async function admitUiTexts(
  database: Database,
  translation: Translation,
  locale: string,
  missing: readonly string[],
  missingKeys: readonly string[],
) {
  if (missing.length > 0 && !await orm(database).table("translation_groups")
    .whereBinary("group_key", legacyAdminUiGroup).select("group_key").first()) {
    await ensureUiGroupLocale(database, locale);
    for (let i = 0; i < missing.length; i++) {
      await translation.submit(uiGroupKey, missingKeys[i]!, missing[i]!, undefined, { context: uiContext, targetLocale: locale });
    }
  }
  return readUiTextProgress(database, locale, missing, missingKeys);
}

async function readUiTextProgress(database: Database, locale: string, missing: readonly string[], keys: readonly string[]) {
  const active = new Set<string>();
  const ready = new Map<string, string>();
  for (let offset = 0; offset < keys.length; offset += 80) {
    const batch = keys.slice(offset, offset + 80);
    const work = await orm(database)
      .table("translation_sources").as("s")
      .selectRaw("s.key, w.state, case when json_type(r.value_json) = 'text' then json_extract(r.value_json, '$') end as value")
      .joinRaw("left join translation_work w on w.key = s.key collate binary and w.group_key = s.group_key collate binary and w.locale = ? collate binary", locale)
      .joinRaw("left join translation_records r on r.key = s.key collate binary and r.locale = ? collate binary", locale)
      .whereRaw(`(s.group_key = ? collate binary or s.group_key = ? collate binary) and s.key in (${batch.map(() => "?").join(", ")})`, uiGroupKey, legacyAdminUiGroup, ...batch)
      .getResult<{ key: string; state: TranslationWorkState | null; value: string | null }>();
    for (const row of work.results) {
      if (row.value?.trim()) ready.set(row.key, row.value);
      else if (row.state && row.state !== "failed") active.add(row.key);
    }
  }
  return {
    pending: missing.filter((_, i) => active.has(keys[i]!)),
    translations: Object.fromEntries(missing.flatMap((text, i) => {
      const value = ready.get(keys[i]!);
      return value === undefined ? [] : [[text, value] as const];
    })),
  };
}

export async function submitAdminScenes(ctx: RequestContext) {
  const body = ctx.parse(translationValidator.scenes, ctx.body ?? {}, "body");
  try {
    const locale = normalizeTranslationLocale(body.locale);
    if (locale === uiSourceLocale) return ctx.json({ locale, submitted: 0 });
    for (const scene of body.scenes) {
      if (Object.keys(scene.texts).length > sceneTextLimit) throw new TranslationValidationError("Too many scene texts");
    }
    try {
      await assertTranslationAvailable(await ctx.app.ai());
    } catch (error) {
      if (error instanceof AINotConfiguredError || error instanceof AIAgentDisabledError || error instanceof AIProviderDisabledError) {
        ctx.fail(400, "translation_invalid", uiTranslationErrorMessage(error));
      }
      throw error;
    }
    await ensureUiGroupLocale(await ctx.app.database(), locale, sceneGroupKey);
    const translation = await ctx.app.translation();
    for (const scene of body.scenes) {
      await translation.submit(sceneGroupKey, scene.key, scene.texts, undefined, { context: scene.context, targetLocale: locale });
    }
    return ctx.json({ locale, submitted: body.scenes.length });
  } catch (error) {
    failTranslation(ctx, error);
  }
}

export async function readAdminCatalog(ctx: RequestContext) {
  const body = ctx.parse(translationValidator.catalog, ctx.body ?? {}, "body");
  try {
    const locale = normalizeTranslationLocale(body.locale);
    const keys = body.scenes.map((scene) => scene.key);
    const database = await ctx.app.database();
    const [records, sources] = await Promise.all([
      readCurrentTranslationRecords(database, keys, locale),
      orm(database).table("translation_sources").as("s")
        .selectRaw(
          "s.key, s.checksum, s.context, case when w.source_version = s.version then w.state when w.state = 'running' and w.lease_until > ? then 'queued' end as state",
          new Date().toISOString(),
        )
        .joinRaw(
          "left join translation_work w on w.key = s.key collate binary and w.group_key = s.group_key collate binary and w.locale = ? collate binary",
          locale,
        )
        .whereRaw(`s.group_key = ? collate binary and s.key in (${keys.map(() => "?").join(", ")})`, sceneGroupKey, ...keys)
        .getResult<{ key: string; checksum: string; context: string | null; state: TranslationWorkState | null }>(),
    ]);
    const sourceByKey = new Map(sources.results.map((source) => [source.key, source]));
    const changedSources: string[] = [];
    const states: Record<string, TranslationWorkState> = {};
    const updates: Record<string, { stamp: string; texts: Record<string, string> } | null> = {};
    for (const scene of body.scenes) {
      const source = sourceByKey.get(scene.key);
      if (source?.checksum !== scene.checksum || source.context !== scene.context) changedSources.push(scene.key);
      else if (source.state) states[scene.key] = source.state;
      const record = records.get(scene.key);
      const value = record?.value;
      if (!record || !value || typeof value !== "object" || Array.isArray(value)) {
        if (scene.stamp !== undefined) updates[scene.key] = null;
        continue;
      }
      const stamp = `${record.revision}:${record.updatedAt}`;
      if (stamp === scene.stamp) continue;
      const texts = Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] =>
        typeof entry[1] === "string" && Boolean(entry[1].trim())
      ));
      updates[scene.key] = { stamp, texts };
    }
    return ctx.json({ updates, states, changedSources });
  } catch (error) {
    failTranslation(ctx, error);
  }
}

export async function listAdminTranslations(ctx: RequestContext) {
  const query = ctx.parse(translationValidator.list, ctx.query, "query");
  try {
    return ctx.json(await (await ctx.app.translation()).list(query));
  } catch (error) {
    failTranslation(ctx, error);
  }
}

export async function readAdminTranslation(ctx: RequestContext) {
  const query = ctx.parse(translationValidator.read, ctx.query, "query");
  try {
    const record = await (await ctx.app.translation()).get(query.key, query.locale);
    if (!record) ctx.fail(404, "translation_not_found", "Translation record is missing");
    return ctx.json(record);
  } catch (error) {
    failTranslation(ctx, error);
  }
}

export async function updateAdminTranslation(ctx: RequestContext) {
  const body = ctx.parse(translationValidator.update, ctx.body, "body");
  try {
    const saved = await (await ctx.app.translation()).put({ ...body, origin: "translated" });
    return ctx.json(saved);
  } catch (error) {
    failTranslation(ctx, error);
  }
}

export async function readAdminTranslationProgress(ctx: RequestContext) {
  ctx.parse(translationValidator.progress, ctx.query, "query");
  try {
    return ctx.json(await (await ctx.app.translation()).progress());
  } catch (error) {
    failTranslation(ctx, error);
  }
}

export async function retryAdminTranslations(ctx: RequestContext) {
  const body = ctx.parse(translationValidator.retry, ctx.body, "body");
  try {
    await assertTranslationAvailable(await ctx.app.ai());
    const result = await (await ctx.app.translation()).retry(body);
    return ctx.json(result);
  } catch (error) {
    failTranslation(ctx, error);
  }
}

export async function listAdminTranslationSources(ctx: RequestContext) {
  const query = ctx.parse(translationValidator.sources, ctx.query, "query");
  try {
    return ctx.json(await (await ctx.app.translation()).listSources(query));
  } catch (error) {
    failTranslation(ctx, error);
  }
}

export async function readAdminTranslationSource(ctx: RequestContext) {
  const query = ctx.parse(translationValidator.readSource, ctx.query, "query");
  try {
    const source = await (await ctx.app.translation()).readSource(query.key);
    if (!source) ctx.fail(404, "translation_not_found", "Translation source is missing");
    return ctx.json(source);
  } catch (error) {
    failTranslation(ctx, error);
  }
}

export async function generateAdminTranslation(ctx: RequestContext) {
  const body = ctx.parse(translationValidator.generate, ctx.body ?? {}, "body");
  try {
    return ctx.json(await generateTranslation(await ctx.app.ai(), body));
  } catch (error) {
    failTranslation(ctx, error);
  }
}

export async function translateAdminUi(ctx: RequestContext) {
  const body = ctx.parse(translationValidator.ui, ctx.body ?? {}, "body");
  try {
    const translation = await ctx.app.translation();
    const database = await ctx.app.database();
    const found = await collectUiTexts({
      async getMany(keys, locale) {
        const records = await readCurrentTranslationRecords(database, keys, locale);
        return keys.map((key) => records.get(key));
      },
    }, body);
    if (!body.follow && found.missing.length > 0) {
      try {
        await assertTranslationAvailable(await ctx.app.ai());
      } catch (error) {
        if (error instanceof AINotConfiguredError || error instanceof AIAgentDisabledError || error instanceof AIProviderDisabledError) {
          ctx.fail(400, "translation_invalid", uiTranslationErrorMessage(error), { translations: found.translations });
        }
        throw error;
      }
    }
    const progress = body.follow
      ? await readUiTextProgress(database, found.locale, found.missing, found.keys)
      : await admitUiTexts(database, translation, found.locale, found.missing, found.keys);
    return ctx.json({
      translations: { ...found.translations, ...progress.translations },
      pending: progress.pending,
    });
  } catch (error) {
    failTranslation(ctx, error);
  }
}

export async function clearAdminTranslationGroup(ctx: RequestContext) {
  const body = ctx.parse(translationValidator.clearGroup, ctx.body, "body");
  try {
    await (await ctx.app.translation()).clear(body);
    return ctx.json({ groupKey: body.groupKey, cleared: true });
  } catch (error) {
    failTranslation(ctx, error);
  }
}

export async function deleteAdminTranslation(ctx: RequestContext) {
  const body = ctx.parse(translationValidator.delete, ctx.body, "body");
  try {
    const deleted = await (await ctx.app.translation()).delete(body.key, body.locale, body.expectedRevision);
    return ctx.json({
      key: body.key,
      locale: normalizeTranslationLocale(body.locale),
      deleted,
    });
  } catch (error) {
    failTranslation(ctx, error);
  }
}

function failTranslation(ctx: RequestContext, error: unknown): never {
  if (error instanceof ServiceFailure) throw error;
  if (error instanceof TranslationValidationError || error instanceof TranslationShapeError || error instanceof AIError) {
    ctx.fail(400, "translation_invalid", error.message);
  }
  if (error instanceof TranslationConflictError) {
    ctx.fail(409, "translation_conflict", error.message);
  }
  throw error;
}
