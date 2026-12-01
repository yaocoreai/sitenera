export type DraftBaseline = { name?: string; value: unknown };

export function nextDraftBaseline(baseline: DraftBaseline | null, values: Record<string, unknown>, changedName?: string) {
  if (!changedName) {
    const key = JSON.stringify(values);
    if (baseline && baseline.name === undefined && baseline.value === key) return { baseline, changed: false };
    return { baseline: { value: key }, changed: baseline !== null };
  }
  const value = valueAt(values, changedName);
  if (baseline?.name === changedName && baseline.value === value) return { baseline, changed: false };
  return { baseline: { name: changedName, value }, changed: baseline !== null };
}

function valueAt(values: Record<string, unknown>, path: string) {
  if (!path.includes(".")) return values[path];
  return path.split(".").reduce<unknown>((current, key) => {
    if (!current || typeof current !== "object") return undefined;
    return (current as Record<string, unknown>)[key];
  }, values);
}
