import { z } from "zod";

const calendarDate = z.iso.date();
export const pickerClockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const pickerDateTimePattern = /^(\d{4}-\d{2}-\d{2})[ T]((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)Z?$/;

export function readPickerDateTime(value: unknown): { day: string; time: string } | undefined {
  if (typeof value !== "string") return;
  const parsed = pickerDateTimePattern.exec(value.trim());
  const day = parsed?.[1];
  const time = parsed?.[2];
  if (!day || !time || !calendarDate.safeParse(day).success) return;
  return { day, time };
}

export function pickerClockWithPrecision(time: string, useSeconds: boolean) {
  return useSeconds && time.length === 5 ? `${time}:00` : time;
}

export function readPickerWallClock(value: unknown): string | undefined {
  const parts = readPickerDateTime(value);
  return parts ? `${parts.day} ${parts.time}` : undefined;
}
