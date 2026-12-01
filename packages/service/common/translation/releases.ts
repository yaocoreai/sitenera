import type { Database } from "@platform/capability/contracts.ts";

export function isTranslationRelease(generation: string | null | undefined): generation is string {
  return typeof generation === "string" && /^release-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(generation);
}

export function createTranslationReleaseGeneration() {
  return `release-${crypto.randomUUID()}`;
}

export function readTranslationReleaseSequence(database: Database, locale: string, generation: string) {
  return database.prepare("select sequence from translation_releases where locale=? and generation=?")
    .bind(locale, generation).first<{ sequence: number }>();
}

export async function captureTranslationRelease(database: Database, locale: string, generation: string) {
  if (database.dialect !== "sqlite" || !isTranslationRelease(generation)) throw new Error("Invalid translation release");
  const lookup = () => readTranslationReleaseSequence(database, locale, generation);
  const existing = await lookup();
  if (existing) return existing.sequence;
  try {
    await database.batch([
      database.prepare(`insert into translation_releases(locale,generation,sequence,created_at)
        select ?,?,coalesce(max(sequence),0)+1,? from translation_releases where locale=?`)
        .bind(locale, generation, new Date().toISOString(), locale),
      database.prepare(`with target as (
          select locale, sequence from translation_releases where locale=? and generation=?
        ), previous as (
          select older.* from translation_release_records older join target on older.locale=target.locale
          where older.sequence=(select max(history.sequence) from translation_release_records history
            where history.locale=older.locale and history.key=older.key and history.sequence<target.sequence)
        )
        insert into translation_release_records(locale,key,sequence,value_json,revision,source_checksum,source_version,origin,created_at,updated_at)
        select target.locale,live.key,target.sequence,live.value_json,live.revision,live.source_checksum,live.source_version,live.origin,live.created_at,live.updated_at
        from target join translation_records live on live.locale=target.locale
        left join previous on previous.key=live.key
        where live.key>='cms.' collate binary and live.key<'cms/' collate binary
          and (previous.value_json is not live.value_json or previous.revision is not live.revision
            or previous.source_checksum is not live.source_checksum or previous.source_version is not live.source_version
            or previous.origin is not live.origin or previous.created_at is not live.created_at or previous.updated_at is not live.updated_at)
        union all
        select target.locale,previous.key,target.sequence,null,null,null,null,null,null,null
        from target join previous on previous.locale=target.locale
        where previous.value_json is not null and not exists (select 1 from translation_records live
          where live.locale=previous.locale and live.key=previous.key)`).bind(locale, generation),
    ]);
  } catch (error) {
    const concurrent = await lookup();
    if (concurrent) return concurrent.sequence;
    throw error;
  }
  const captured = await lookup();
  if (!captured) throw new Error("Translation release was not captured");
  return captured.sequence;
}
