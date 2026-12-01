export function preferPeriodRows<T extends { period_start: string; timezone: string; updated_at?: string }>(rows: readonly T[], timeZone: string) {
  const chosen = new Map<string, T>();
  for (const row of rows) {
    const current = chosen.get(row.period_start);
    if (!current || (row.timezone === timeZone && current.timezone !== timeZone)) {
      chosen.set(row.period_start, row);
      continue;
    }
    if (current.timezone === timeZone || row.timezone === timeZone) continue;
    const stamp = row.updated_at ?? "";
    const currentStamp = current.updated_at ?? "";
    if (stamp > currentStamp || (stamp === currentStamp && row.timezone < current.timezone)) {
      chosen.set(row.period_start, row);
    }
  }
  return [...chosen.values()].sort((left, right) => left.period_start < right.period_start ? -1 : left.period_start > right.period_start ? 1 : 0);
}

export function preferZoneRows<T extends { timezone: string; updated_at?: string }>(rows: readonly T[], timeZone: string) {
  if (rows.some((row) => row.timezone === timeZone)) return rows.filter((row) => row.timezone === timeZone);
  let fallback = "";
  let newest = "";
  for (const row of rows) {
    const stamp = row.updated_at ?? "";
    if (!fallback || stamp > newest || (stamp === newest && row.timezone < fallback)) {
      fallback = row.timezone;
      newest = stamp;
    }
  }
  return fallback ? rows.filter((row) => row.timezone === fallback) : [];
}
