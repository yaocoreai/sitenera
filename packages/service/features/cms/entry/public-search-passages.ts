import { entrySearchPosition, type PublicEntrySearchTerm } from "./public-search-terms.ts";

const focusedExcerptLength = 600;
const focusOccurrenceLimit = 24;

export function entryPassages(
  text: string,
  terms: readonly PublicEntrySearchTerm[],
  focus: readonly string[],
  excerptLength: number,
) {
  const normalized = text.toLowerCase();
  const positions = terms.map(term => entrySearchPosition(normalized, term));
  const start = Math.max(0, (positions.find(index => index >= 0) ?? 0) - 60);
  const regular = { text: excerpt(text, start, excerptLength), score: matchScore(positions), focused: false };
  if (!focus.length || !regular.score) return [regular];

  const starts = new Set<number>();
  for (const phrase of focus) {
    let index = normalized.indexOf(phrase);
    for (let seen = 0; index >= 0 && seen < focusOccurrenceLimit; seen++) {
      starts.add(Math.max(0, index - 75));
      index = normalized.indexOf(phrase, index + phrase.length);
    }
  }
  const candidates = [...starts].flatMap(offset => {
    const passage = normalized.slice(offset, offset + focusedExcerptLength);
    const matches = terms.map(term => entrySearchPosition(passage, term));
    const score = matchScore(matches);
    if (!score) return [];
    return [{ offset, text: excerpt(text, offset, focusedExcerptLength), score, focused: true }];
  }).sort((left, right) => right.score - left.score || left.offset - right.offset);
  const first = candidates[0];
  if (!first) return [regular];
  const second = candidates.find(candidate => Math.abs(candidate.offset - first.offset) >= focusedExcerptLength / 2);
  return second ? [first, second, regular] : [first, regular];
}

function matchScore(positions: readonly number[]) {
  return positions.reduce((score, position, index) => score + (position >= 0 ? positions.length - index : 0), 0);
}

function excerpt(text: string, start: number, length: number) {
  const end = start + length;
  return (start ? "…" : "") + text.slice(start, end).trim() + (end < text.length ? "…" : "");
}

export function entryListPassages(
  lists: readonly { introduction: string; items: readonly string[] }[],
  terms: readonly PublicEntrySearchTerm[],
  focus: readonly string[],
) {
  if (!focus.length) return [];
  return lists.flatMap(({ introduction, items }) => {
    const lead = introduction.toLowerCase();
    const score = matchScore(terms.map(term => entrySearchPosition(lead, term)));
    if (!items.length || !score || !focus.some(phrase => lead.includes(phrase))) return [];
    const text = [introduction, ...items.map(item => "- " + item)].join("\n");
    return text.length <= focusedExcerptLength ? [{ text, score, focused: true, kind: "list" as const }] : [];
  }).sort((left, right) => right.score - left.score).slice(0, 2);
}
