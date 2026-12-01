import type { ReportDataset } from "./types.ts";

type CategoryRow = Readonly<{ key: string; label?: string; count: number | null }>;

export function categoryCountDataset(
  id: string,
  title: string,
  metricId: string,
  rows: readonly CategoryRow[] = [],
  description?: string,
): ReportDataset {
  return {
    id, title, description,
    dimension: { kind: "category", label: title },
    metricIds: [metricId],
    rows: rows.map(({ key, label, count }) => ({ key, label, values: { [metricId]: count } })),
  };
}

export function statusCountDataset(
  id: string,
  title: string,
  metricId: string,
  states: readonly { key: string; label: string }[],
  counts: Readonly<Record<string, number>> | undefined,
): ReportDataset {
  if (!counts) return {
    ...categoryCountDataset(id, title, metricId),
    unavailable: "Status counts were not loaded.",
  };
  const listed = new Map(states.map(({ key, label }) => [key, label]));
  return categoryCountDataset(id, title, metricId, [...new Set([...listed.keys(), ...Object.keys(counts)])].map((key) => ({
    key, label: listed.get(key), count: Object.hasOwn(counts, key) ? counts[key]! : 0,
  })));
}
