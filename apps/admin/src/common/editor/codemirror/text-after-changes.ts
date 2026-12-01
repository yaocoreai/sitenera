import type { ChangeSet } from "@codemirror/state";

export function textAfterChanges(previous: string, changes: ChangeSet, oldLength: number) {
  if (previous.length !== oldLength) return undefined;
  const parts: string[] = [];
  let cursor = 0;
  changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    parts.push(previous.slice(cursor, from));
    parts.push(inserted.toString());
    cursor = to;
  });
  parts.push(previous.slice(cursor));
  return parts.join("");
}
