import { asRecord, grantedConsent, readString } from "./refs.ts";

export const documentInjectionPlacements = ["head-start", "head-end", "body-start", "body-end"] as const;
export type DocumentInjectionPlacement = (typeof documentInjectionPlacements)[number];

export type ResolvedSnippet = Readonly<{ code: string; sandbox: boolean }>;

export type ResolvedDocumentInjections = Readonly<{
  snippetsByPlacement: Readonly<Record<DocumentInjectionPlacement, readonly ResolvedSnippet[]>>;
  subscriptions: readonly string[];
}>;

export function resolveDocumentInjections(
  injections: readonly unknown[],
  consentCookie: string | undefined,
  consentVersionValue: number,
): ResolvedDocumentInjections {
  const granted = grantedConsent(consentCookie, consentVersionValue);
  const snippetsByPlacement: Record<DocumentInjectionPlacement, ResolvedSnippet[]> = {
    "head-start": [],
    "head-end": [],
    "body-start": [],
    "body-end": [],
  };
  const subscriptions: string[] = [];
  for (const record of orderedDocumentInjections(injections)) {
    if (!consentAllows(record, granted)) continue;
    if (Array.isArray(record.snippets)) {
      for (const snippet of record.snippets) {
        const row = asRecord(snippet);
        if (!row) continue;
        const placement = readString(row.placement) as DocumentInjectionPlacement;
        if (!documentInjectionPlacements.includes(placement)) continue;
        const code = readString(row.code);
        if (code) snippetsByPlacement[placement].push({ code, sandbox: row.sandbox === true });
      }
    }
    if (Array.isArray(record.subscriptions)) {
      for (const subscription of record.subscriptions) {
        const row = asRecord(subscription);
        const code = row ? readString(row.code) : "";
        if (code) subscriptions.push(code);
      }
    }
  }
  return { snippetsByPlacement, subscriptions };
}

export function orderedDocumentInjections(injections: readonly unknown[]) {
  return injections.flatMap(item => {
    const record = asRecord(item);
    return record ? [record] : [];
  }).sort((left, right) => sortOrder(left) - sortOrder(right));
}

function consentAllows(record: Readonly<Record<string, unknown>>, granted: ReadonlySet<string>) {
  if (!Object.hasOwn(record, "requiredConsent")) return true;
  const required = record.requiredConsent;
  if (!Array.isArray(required)) return false;
  return required.every((entry) => typeof entry === "string" && granted.has(entry));
}

function sortOrder(record: Readonly<Record<string, unknown>>) {
  const value = Number(record.sortOrder);
  return Number.isSafeInteger(value) ? value : 0;
}
