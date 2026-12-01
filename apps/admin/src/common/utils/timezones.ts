import { optionsForValues, searchFormOptions } from '@admin/common/form/option-search';
import type { FormFieldOption } from '@admin/common/form/types';
import { suggestedTimeZones } from '@admin/enums/timezones';

const fallbackZones = ['UTC'];

function formatTimeZoneLabel(zone: string, now: Date) {
  try {
    const offset = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      timeZoneName: 'shortOffset',
      hour: 'numeric',
    })
      .formatToParts(now)
      .find((part) => part.type === 'timeZoneName')?.value;
    return offset && offset !== zone ? `${zone} (${offset})` : zone;
  } catch {
    return zone;
  }
}

function supportedTimeZones() {
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const values = zones.length > 0 ? [...zones] : [...fallbackZones];
  if (!values.includes('UTC')) values.unshift('UTC');
  return values;
}

let cachedOptions: FormFieldOption[] | undefined;

function baseTimeZoneOptions() {
  if (cachedOptions) return cachedOptions;
  const now = new Date();
  const seen = new Set<string>();
  cachedOptions = supportedTimeZones().flatMap((zone) => {
    if (seen.has(zone)) return [];
    seen.add(zone);
    return [{ label: formatTimeZoneLabel(zone, now), value: zone }];
  });
  return cachedOptions;
}

export function canonicalTimeZone(zone: string) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone || zone;
  } catch {
    return zone;
  }
}

export function timeZoneSelectOptions(...extra: Array<string | undefined>): FormFieldOption[] {
  const options = baseTimeZoneOptions();
  const seen = new Set(options.map((option) => option.value.toLowerCase()));
  const now = new Date();
  const additions = extra.flatMap((zone) => {
    const raw = zone?.trim();
    if (!raw) return [];
    const value = canonicalTimeZone(raw);
    const key = value.toLowerCase();
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ label: formatTimeZoneLabel(value, now), value }];
  });
  return additions.length > 0 ? [...additions, ...options] : options;
}

export function timeZoneOptionsForCodes(codes: readonly string[]): FormFieldOption[] {
  return optionsForValues(timeZoneSelectOptions(...codes), codes);
}

export function searchTimeZoneOptions(query: string, limit = 40): FormFieldOption[] {
  if (!query.trim()) return timeZoneOptionsForCodes([...suggestedTimeZones]).slice(0, limit);
  return searchFormOptions(timeZoneSelectOptions(), query, limit);
}
