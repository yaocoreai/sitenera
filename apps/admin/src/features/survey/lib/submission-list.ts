import {
  surveyRemarkFilters,
  type SurveyMark as SubmissionMark,
  type SurveyRemarkFilter,
} from "../types/survey-record.ts";

export { surveyRemarkFilters, type SurveyRemarkFilter };
type SubmissionMarks = Record<SubmissionMark, number>;
export type RemarkListFilter = "" | SurveyRemarkFilter;

export type RemarkListCache<TItem> = {
  items?: TItem[];
  total?: number;
  marks?: SubmissionMarks;
};

export function listAfterRemarkSave<TItem extends { id: string; mark: SubmissionMark }>(
  current: RemarkListCache<TItem> | undefined,
  row: { id: string },
  nextRemark: string,
  filter: RemarkListFilter,
): RemarkListCache<TItem> | undefined {
  if (!current?.items) return current;
  const listed = current.items.find((item) => item.id === row.id);
  if (!listed) return current;
  if (remarkRemainsListed(filter, nextRemark)) {
    return {
      ...current,
      items: current.items.map((item) => item.id === row.id ? { ...item, remark: nextRemark } : item),
    };
  }
  const total = Number(current.total);
  const marks = current.marks
    ? { ...current.marks, [listed.mark]: Math.max(0, Number(current.marks[listed.mark] ?? 0) - 1) }
    : undefined;
  return {
    ...current,
    items: current.items.filter((item) => item.id !== row.id),
    ...(Number.isFinite(total) ? { total: Math.max(0, total - 1) } : {}),
    ...(marks ? { marks } : {}),
  };
}

const remarkListed = {
  present: (text: string) => text !== "",
  absent: (text: string) => text === "",
} as const satisfies Record<SurveyRemarkFilter, (text: string) => boolean>;

function remarkRemainsListed(filter: RemarkListFilter, remark: string) {
  if (!filter) return true;
  return remarkListed[filter](remark.trim());
}
