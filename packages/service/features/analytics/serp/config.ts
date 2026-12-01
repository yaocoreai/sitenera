import { readDomainsRecord } from "../../cms/service.ts";
import { type Frequency } from "./cadence.ts";
import type { Config } from "../../../common/config/contracts.ts";
import { defineValidator } from "../../../common/route/validator.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { writeSettings } from "../search-config.ts";
import { engines, providers, type Engine, type Provider } from "./provider.ts";

type Settings = { enabled: boolean; provider: Provider; domain: string; country: string; language: string; encryptedCredential: string };
type StoredChannel = Settings & { channelId: string; revision: number };
export type Channel = StoredChannel & { engine: Engine; executionId: string; legacyFrequency?: Frequency; legacyAnchorDay?: string };
export type SerpSettings = { channels: Channel[] };
export const legacyChannel = "00000000-0000-4000-8000-000000000001";
export const serpKey = (engine: Engine) => "analytics.search.serp." + engine;
const channelsKey = "analytics.search.serp.channels";
const settingsSchema = defineValidator(s => s.object({
  revision: s.integer().min(0),
  channels: s.array(s.object({
    engine: s.enum(engines), channelId: s.string().min(1).max(64), provider: s.enum(providers), domain: s.string().trim().max(253),
    country: s.string().pattern(/^[A-Z]{2}$/), language: s.string().trim().max(8).pattern(/^[a-z]{2,3}(?:-[a-z]{2,4})?$/),
    credential: s.string().trim().max(1024).optional(),
  })),
}));

export async function channelList(config: Config): Promise<SerpSettings & { revision: number }> {
  const [saved, ...older] = await config.getMany([channelsKey, ...engines.map(serpKey)]);
  if (saved) {
    const stored = saved.value as { channels: (Channel & { frequency?: Frequency; anchorDay?: string })[] };
    return { channels: stored.channels.map(({ frequency, anchorDay, ...channel }) => ({
      ...channel, legacyFrequency: channel.legacyFrequency ?? frequency, legacyAnchorDay: channel.legacyAnchorDay ?? anchorDay,
    })), revision: saved.version };
  }
  const channels = older.flatMap((row, index) => {
    if (!row) return [];
    const engine = engines[index]!;
    const value = row.value as Settings | { channels: StoredChannel[] };
    const items = "channels" in value ? value.channels : [{ ...value, channelId: legacyChannel, revision: row.version }];
    return items.map(item => ({ ...item, engine, channelId: engine + ":" + item.channelId, executionId: item.channelId }));
  });
  if (older.some(Boolean)) return { channels, revision: 0 };
  const domains = (await readDomainsRecord(config)).value.items;
  const site = domains.find(domain => domain.canonicalPolicy === "independent");
  return { revision: 0, channels: engines.map((engine, index) => {
    const id = "00000000-0000-4000-8000-00000000000" + (index + 2);
    return { engine, channelId: id, executionId: id, revision: 1, provider: "direct",
      domain: site?.host ?? "", enabled: Boolean(site?.host), country: "US", language: "en-us",
      encryptedCredential: "" };
  }) };
}

export async function serpConnection(config: Config, engine: Engine) {
  const { channels } = await channelList(config);
  return { channels: channels.filter(channel => channel.engine === engine) };
}

async function publicConnection(config: Config) {
  const { channels, revision } = await channelList(config);
  return { revision, channels: channels.map(({ encryptedCredential, revision: _, executionId: __, legacyFrequency: ___, legacyAnchorDay: ____, ...channel }) =>
    ({ ...channel, configured: channel.provider === "direct" || Boolean(encryptedCredential) })) };
}

export async function readSerp(ctx: RequestContext) {
  return ctx.json(await publicConnection(await ctx.app.config()));
}

export async function saveSerp(ctx: RequestContext) {
  const input = ctx.parse(settingsSchema, ctx.body, "body");
  const config = await ctx.app.config();
  const previous = await channelList(config);
  if (input.revision !== previous.revision) ctx.fail(409, "search_conflict", "Settings changed. Reload the page.");
  if (new Set(input.channels.map(c => c.channelId)).size !== input.channels.length)
    ctx.fail(400, "duplicate_channel", "Duplicate channel ID.");

  const channels: Channel[] = [];
  for (const { credential, ...item } of input.channels) {
    const old = previous.channels.find(c => c.channelId === item.channelId);
    const domain = item.domain.toLowerCase().replace(/\.$/, "");
    if (domain && !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(domain))
      ctx.fail(400, "invalid_domain", "Enter the target hostname.");
    if (credential && item.provider === "dataforseo" && !/^[^:\s]+:.+$/.test(credential))
      ctx.fail(400, "invalid_credential", "Enter the DataForSEO API login and password.");
    let encryptedCredential = old?.provider === item.provider ? old.encryptedCredential : "";
    if (item.provider !== "direct" && (credential || (encryptedCredential && old && old.engine !== item.engine))) {
      const crypto = await ctx.app.crypto();
      const plain = credential || await crypto.decrypt(encryptedCredential, serpKey(old!.engine));
      encryptedCredential = await crypto.encrypt(plain, serpKey(item.engine));
    }
    const enabled = Boolean(domain && (item.provider === "direct" || encryptedCredential));
    const unchanged = old && old.engine === item.engine && old.enabled === enabled && old.provider === item.provider && old.domain === domain
      && old.country === item.country && old.language === item.language && old.encryptedCredential === encryptedCredential;
    const executionId = old?.engine === item.engine ? old.executionId : crypto.randomUUID();
    channels.push({ ...item, enabled, ...(old?.legacyFrequency && { legacyFrequency: old.legacyFrequency, legacyAnchorDay: old.legacyAnchorDay ?? "1970-01-01" }),
      domain, encryptedCredential, executionId, revision: unchanged ? old.revision : (old?.revision ?? 0) + 1 });
  }
  await writeSettings(ctx, channelsKey, { channels }, input.revision);
  return ctx.json(await publicConnection(config));
}
