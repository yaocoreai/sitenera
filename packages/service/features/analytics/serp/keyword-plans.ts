import type { SearchSettings } from "../search-console.ts";
import type { Channel } from "./config.ts";
import { nextCheck, type Frequency } from "./cadence.ts";

export type KeywordPlan = { keyword: string; channelIds: string[] | null; frequency: Frequency; enabled: boolean; anchorDay: string };

export function defaultPlan(keyword: string): KeywordPlan {
  return { keyword, channelIds: null, enabled: true, frequency: "daily", anchorDay: "1970-01-01" };
}

export function retainPlans(settings: SearchSettings | undefined, keywords: string[]) {
  const plans = settings?.plans ?? [];
  return keywords.flatMap(keyword => {
    const existing = plans.find(plan => plan.keyword === keyword);
    if (existing) return [existing];
    return settings?.keywords.includes(keyword) ? [] : [defaultPlan(keyword)];
  });
}

export function keywordSchedule(plan: KeywordPlan | undefined, channel: Channel) {
  if (!channel.enabled || plan?.enabled === false || (plan?.channelIds && !plan.channelIds.includes(channel.channelId))) return null;
  return { engine: channel.engine, frequency: plan?.frequency ?? channel.legacyFrequency ?? "daily",
    anchorDay: plan?.anchorDay ?? channel.legacyAnchorDay ?? "1970-01-01" };
}

export function nextKeywordCheck(settings: SearchSettings | undefined, channels: Channel[], now: Date, keyword?: string) {
  let next: string | null = null;
  for (const term of settings?.keywords ?? []) {
    if (keyword && keyword !== term) continue;
    const plan = settings?.plans?.find(item => item.keyword === term);
    for (const channel of channels) {
      const schedule = keywordSchedule(plan, channel);
      const time = schedule && nextCheck(schedule, now);
      if (time && (!next || time < next)) next = time;
    }
  }
  return next;
}
