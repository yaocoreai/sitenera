import type { Engine } from "./provider.ts";

export const frequencies = ["daily", "every_3_days", "weekly", "manual"] as const;
export type Frequency = typeof frequencies[number];
const days = { daily: 1, every_3_days: 3, weekly: 7 };
const dayMs = 86_400_000;
export const dispatchMinute = { google: 20, bing: 25 };

function dailySlot(engine: Engine, day: string) {
  return Date.parse(day + "T09:" + dispatchMinute[engine] + ":00.000Z");
}

export function firstScheduledDay(engine: Engine, now: Date) {
  const today = now.toISOString().slice(0, 10);
  return new Date(dailySlot(engine, today) + (now.getTime() > dailySlot(engine, today) ? dayMs : 0)).toISOString().slice(0, 10);
}

type Plan = { engine: Engine; frequency: Frequency; anchorDay: string };

export function dueOn(plan: Plan, day: string) {
  const elapsed = (Date.parse(day) - Date.parse(plan.anchorDay)) / dayMs;
  return plan.frequency !== "manual" && elapsed >= 0 && elapsed % days[plan.frequency] === 0;
}

export function nextCheck(plan: Plan, now: Date) {
  if (plan.frequency === "manual") return null;
  const earliest = firstScheduledDay(plan.engine, now);
  const period = days[plan.frequency] * dayMs;
  const start = dailySlot(plan.engine, plan.anchorDay);
  const steps = Math.max(0, Math.ceil((dailySlot(plan.engine, earliest) - start) / period));
  return new Date(start + steps * period).toISOString();
}
