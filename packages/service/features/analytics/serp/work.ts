import { keywordSchedule } from "./keyword-plans.ts";
import { dueOn } from "./cadence.ts";
import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { ObjectStorage } from "@platform/storage/contracts.ts";
import type { Config } from "../../../common/config/contracts.ts";
import type { CryptoService } from "../../../common/crypto/contracts.ts";
import { isDatabaseConstraintError } from "../../../common/database/error.ts";
import type { Queue } from "../../../common/queue/model/contracts.ts";
import { loadSearchSettings } from "../search-config.ts";
import { legacyChannel, serpConnection, serpKey, type Channel } from "./config.ts";
import { dispatchJob, sampleJob } from "./jobs.ts";
import { adapters, matchDomain, type Engine, type OrganicResult, type Provider } from "./provider.ts";

type Sample = {
  id: string; day: string; engine: Engine; keyword: string; provider: Provider; domain: string;
  country: Channel["country"]; language: string; revision: number; status: string;
  position: number | null; url: string | null; result_count: number | null; checked_at: string | null; error: string | null;
};

async function fingerprint(parts: unknown[]) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function enqueueSample(db: Database, queue: Queue, engine: Engine, keyword: string, day: string,
  settings: Channel, scheduled = false) {
  const { executionId: channelId, revision } = settings;
  const baseId = await fingerprint(channelId === legacyChannel ? [day, engine, keyword, revision] : [day, engine, keyword, channelId, revision]);
  const table = orm(db).table("analytics_serp_samples");
  let id = baseId;
  for (let attempt = 1; ; attempt++) {
    const existing = await table.select("status").where("id", id).first<{ status: string }>();
    if (!existing) break;
    if (existing.status !== "cancelled") return id;
    id = await fingerprint([baseId, attempt]);
  }
  const plan = await queue.prepare({ job: sampleJob, payload: { id, channelId, scheduled }, idempotencyKey: id, intentFingerprint: id });
  try {
    await db.batch([table.insert({ id, day, engine, keyword, revision, channel_id: channelId, domain: settings.domain,
      country: settings.country, language: settings.language, provider: settings.provider, status: "queued", job_id: plan.receipt.jobId }).statement(), ...plan.statements]);
  } catch (error) {
    if (isDatabaseConstraintError(error, "unique") && await table.select("id").where("id", id).first()) return id;
    throw error;
  }
  await queue.dispatch(plan);
  return id;
}

export async function dispatchSamples(db: Database, config: Config, queue: Queue, input: { day: string; engine: Engine; after: string; afterChannel?: string }) {
  const { channels } = await serpConnection(config, input.engine);
  const enabled = channels.filter(c => c.enabled).sort((a,b) => a.executionId.localeCompare(b.executionId));
  if (!enabled.length) return;
  const settings = (await loadSearchSettings(config))?.settings;
  const terms = settings?.keywords ?? [];
  let count = 0;
  let cursor = { after: input.after, afterChannel: input.afterChannel };
  for (const term of [...terms].sort()) {
    if (term < input.after) continue;
    const plan = settings?.plans?.find(p => p.keyword === term);
    for (const channel of enabled) {
      const schedule = keywordSchedule(plan, channel);
      if (!schedule || !dueOn(schedule, input.day)) continue;
      if (term === input.after && (!input.afterChannel || channel.executionId.localeCompare(input.afterChannel) <= 0)) continue;
      if (count === 4) {
        const next = { ...input, ...cursor };
        const key = await fingerprint([next.day, next.engine, next.after, next.afterChannel]);
        await queue.enqueue({ job: dispatchJob, payload: next, idempotencyKey: key, intentFingerprint: key });
        return;
      }
      await enqueueSample(db, queue, input.engine, term, input.day, channel, true);
      cursor = { after: term, afterChannel: channel.executionId };
      count++;
    }
  }
}

export async function runSample(db: Database, config: Config, cryptoService: CryptoService,
  storage: ObjectStorage, id: string, signal: AbortSignal, channelId = legacyChannel, scheduled = false) {
  const table = orm(db).table("analytics_serp_samples");
  const row = await table.select("id", "day", "engine", "keyword", "provider", "domain", "country", "language", "revision", "status").where("id", id).first<Sample>();
  if (!row || row.status === "complete" || row.status === "cancelled") return;
  const key = "analytics/serp/" + row.day + "/" + id + ".json";
  const update = (fields: Record<string, string | number | null>) => table.where("id", id).update(fields).run();
  try {
    const { channels } = await serpConnection(config, row.engine);
    const channel = channels.find(c => c.executionId === channelId);
    const tracked = await loadSearchSettings(config);
    const plan = tracked?.settings.plans?.find(p => p.keyword === row.keyword);
    const schedule = channel && keywordSchedule(plan, channel);
    if (!channel || !schedule || (scheduled && !dueOn(schedule, row.day)) || row.revision !== channel.revision || row.domain !== channel.domain || !tracked?.settings.keywords.includes(row.keyword)) {
      await update({ status: "cancelled" });
      return;
    }
    const existing = await storage.get(key);
    let snapshot: { checkedAt: string; results: OrganicResult[] };
    if (existing?.body) {
      snapshot = await new Response(existing.body).json() as typeof snapshot;
    } else {
      await update({ status: "running", error: null });
      const credential = channel.provider === "direct" ? "" : await cryptoService.decrypt(channel.encryptedCredential, serpKey(row.engine));
      snapshot = await adapters[row.provider](row, credential, signal);
      await storage.put(key, JSON.stringify({ channelId, engine: row.engine, keyword: row.keyword, domain: row.domain,
        country: row.country, language: row.language, device: "desktop", provider: row.provider, ...snapshot }), { contentType: "application/json" });
    }
    const match = matchDomain(snapshot.results, row.domain);
    await update({ status: "complete", position: match?.rank ?? null, url: match?.url ?? null,
      result_count: snapshot.results.length, checked_at: snapshot.checkedAt, channel_id: channelId, snapshot_key: key, error: null });
  } catch (error) {
    let message = "SERP check failed.";
    if (error instanceof Error) {
      if (/^SERP provider HTTP \d{3}$/.test(error.message)) message = error.message;
      if (row.provider === "direct" && error.message === "SERP results unavailable.") message = error.message;
    }
    await update({ status: "failed", error: message });
    throw new Error(message);
  }
}
