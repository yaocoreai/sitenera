import {
  assertBackgroundDefinitionKey,
  assertBackgroundDefinitionRevision,
} from "../queue/service.ts";
import {
  assertBackgroundReplaySafety,
  type BackgroundReplaySafety,
} from "../queue/service.ts";

export type ScheduleTriggerSource = "cron" | "manual" | "recovery";
export type ScheduleTrigger = Readonly<{
  scheduledAt: string;
  triggerSource: ScheduleTriggerSource;
}>;
export type ScheduleDefinition = Readonly<{
  key: string;
  revision?: number;
  cron: string;
  replaySafety: BackgroundReplaySafety;
}>;

export function defineSchedule(
  definition: ScheduleDefinition,
): ScheduleDefinition {
  assertBackgroundDefinitionKey(definition.key);
  assertBackgroundDefinitionRevision(definition.revision);
  const cron = definition.cron.trim();
  if (!isSupportedScheduleCron(cron))
    throw new Error(`Invalid Schedule cron for ${definition.key}`);
  assertBackgroundReplaySafety(definition.replaySafety, definition.key);
  return Object.freeze({ ...definition, cron });
}

export function isSupportedScheduleCron(cron: string): boolean {
  const normalized = cron.trim();
  if (normalized === "* * * * *") return true;
  const interval = /^\*\/(\d{1,2}) \* \* \* \*$/.exec(normalized);
  if (interval) {
    const minutes = Number(interval[1]);
    return Number.isSafeInteger(minutes) && minutes >= 1 && minutes <= 59;
  }
  const hourly = /^(\d{1,2}) \* \* \* \*$/.exec(normalized);
  if (hourly) return Number(hourly[1]) <= 59;
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(normalized);
  return Boolean(daily && Number(daily[1]) <= 59 && Number(daily[2]) <= 23);
}
