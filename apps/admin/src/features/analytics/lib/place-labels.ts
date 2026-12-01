import { regionOptionsForCodes } from "@admin/common/utils/regions";
import {
  countryLabel,
  labelFromRegionOption,
  localeLabel,
  type RankRow,
} from "./format";

export function countryRows(rows: readonly { key: string; pageviews: number }[]): RankRow[] {
  return rows.map((row) => ({
    key: row.key,
    pageviews: row.pageviews,
    label: countryLabel(row.key),
  }));
}

export function regionRows(rows: readonly { key: string; pageviews: number }[]): RankRow[] {
  const labels = new Map(regionOptionsForCodes(rows.map((row) => row.key)).map((option) => [option.value, option.label]));
  return rows.map((row) => ({
    key: row.key,
    pageviews: row.pageviews,
    label: labelFromRegionOption(row.key, labels.get(row.key.trim().toLowerCase())),
  }));
}

export function localeRows(rows: readonly { key: string; pageviews: number }[]): RankRow[] {
  return rows.map((row) => ({
    key: row.key,
    pageviews: row.pageviews,
    label: localeLabel(row.key),
  }));
}
