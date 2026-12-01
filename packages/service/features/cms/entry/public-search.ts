import { orm } from "@platform/database/builder.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { maxEntityReadBatchStatements } from "../../../common/database/limits.ts";
import { entrySearchPosition, publicEntrySearchTerm, type PublicEntrySearchTerm } from "./public-search-terms.ts";
import { normalizeSearchText } from "./fixed-search.ts";
import {
  identify,
  presentPublicEntryEvidence,
  publicEntryModels,
  publicEntryRows,
  publicEntrySourceLocale,
  type PublicEntryEvidenceHost,
  type PublicEntryModel,
} from "./public-evidence.ts";

export const publicEntrySearchTermLimit = 4;
const resultLimit = 6;
const focusedCandidateLimit = 12;

export async function searchPublicEntries(
  host: PublicEntryEvidenceHost,
  input: Readonly<{ terms: readonly string[]; focus?: readonly string[]; primaryTopicOnly?: boolean; moduleKey?: string; includeFiles?: boolean }>,
) {
  const keywords = cleanTerms(input.terms);
  const focus = cleanTerms(input.focus ?? []);
  const [locale, models] = await Promise.all([
    publicEntrySourceLocale(host.config),
    keywords.length ? publicEntryModels(host.database, { key: input.moduleKey?.trim().toLowerCase() }) : [],
  ]);
  if (!locale || !keywords.length) return { locale: locale ?? null, items: [] };

  const terms = keywords.map(keyword => publicEntrySearchTerm(keyword, locale));
  const candidateLimit = focus.length ? focusedCandidateLimit : resultLimit;
  const searchable = models.filter(model => model.search.length > 0);
  const prioritizePrimary = input.primaryTopicOnly === true;
  const candidates: { id: string; score: number; attachment: number; primaryMatch: number; model: PublicEntryModel }[] = [];
  for (let offset = 0; offset < searchable.length; offset += maxEntityReadBatchStatements) {
    const chunk = searchable.slice(offset, offset + maxEntityReadBatchStatements);
    const results = await host.database.batch(chunk.map(model =>
      rankedPublicEntries(host.database, model, locale, terms, input.includeFiles === true, prioritizePrimary, candidateLimit)));
    for (const [index, result] of results.entries()) {
      for (const row of (result.results ?? []) as readonly { id: string; score: number; attachment: number; primary_match: number }[]) {
        candidates.push({ id: row.id, score: Number(row.score), attachment: Number(row.attachment), primaryMatch: Number(row.primary_match), model: chunk[index]! });
      }
    }
  }
  candidates.sort((left, right) => right.attachment - left.attachment || right.primaryMatch - left.primaryMatch
    || right.score - left.score || left.id.localeCompare(right.id, "en"));
  const items = await presentPublicEntryEvidence(host, candidates.slice(0, candidateLimit), terms, input.includeFiles === true, { focus });
  if (focus.length && !input.includeFiles) {
    const primary = terms[0]!;
    if (input.primaryTopicOnly) {
      const primaryLists = items.flatMap(item => {
        const excerpts = item.excerpts.filter(excerpt => excerpt.kind === "list"
          && entrySearchPosition(excerpt.text.split("\n", 1)[0]!.toLowerCase(), primary) >= 0);
        if (!excerpts.length) return [];
        const matchedFocusTerms = terms.filter(term => excerpts.some(excerpt =>
          entrySearchPosition(excerpt.text.toLowerCase(), term) >= 0)).map(term => term.text);
        return [{ ...item, excerpts, matchedFocusTerms }];
      });
      if (primaryLists.length) return { locale, items: primaryLists.slice(0, resultLimit) };
    }
    items.sort((left, right) => Number(right.matchedFocusTerms?.includes(primary.text) === true) - Number(left.matchedFocusTerms?.includes(primary.text) === true)
      || (right.matchedFocusTerms?.length ?? 0) - (left.matchedFocusTerms?.length ?? 0));
  }
  return { locale, items: items.slice(0, resultLimit) };
}

function cleanTerms(values: readonly string[]) {
  return [...new Set(values.slice(0, publicEntrySearchTermLimit).map(term => normalizeSearchText(term.slice(0, 100))).filter(Boolean))];
}

function rankedPublicEntries(database: Database, model: PublicEntryModel, locale: string, terms: readonly PublicEntrySearchTerm[], includeFiles: boolean, prioritizePrimary: boolean, candidateLimit: number) {
  const title = model.title?.field.key ?? "";
  const weights = terms.map((_, index) => `select ? as term, ? as pattern, ${terms.length - index} as weight`).join(" union all ");
  const filePredicates = includeFiles ? model.files.map(({ column, field }) => {
    const value = `e.${identify(column)}`;
    return field.many ? `trim(${value}) not in ('', '[]')` : `${value} <> ''`;
  }) : [];
  const attachment = filePredicates.length
    ? `max(case when ${filePredicates.join(" or ")} then 1 else 0 end)`
    : "0";
  const primaryMatch = prioritizePrimary ? `case when terms.weight=${terms.length} then 1 else 0 end` : "0";
  const matches = publicEntryRows(database, model, `e.id, terms.weight * max(case
      when search.search_text=terms.term then case when search.field_key=? then 8 else 6 end
      when instr(search.search_text,terms.term)>0 then case when search.field_key=? then 4 else 2 end
      else 1 end) as score, ${attachment} as attachment, ${primaryMatch} as primary_match`, title, title)
    .joinRaw("join cms_index_search search on search.owner_id=e.id and search.locale=?", locale)
    .joinRaw(`join (${weights}) terms on instr(search.search_text,terms.term)>0 or search.search_text like terms.pattern`,
      ...terms.flatMap(({ text, pattern }) => [text, pattern ?? null]))
    .whereRaw(`search.field_key in (${model.search.map(() => "?").join(",")})`, ...model.search.map(({ field }) => field.key))
    .groupByRaw("e.id, terms.weight")
    .compile();
  return orm(database).table(fromExpression(`(${matches.sql}) hits`))
    .selectRaw("id, sum(score) as score, max(attachment) as attachment, max(primary_match) as primary_match")
    .groupByRaw("id")
    .orderByRaw("attachment desc, primary_match desc, score desc, id")
    .limitRaw(candidateLimit)
    .statement(...matches.bindings);
}
