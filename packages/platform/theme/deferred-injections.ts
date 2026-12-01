import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { consentPurposes, type ConsentPurpose } from "./consent-cookie.ts";
import { documentInjectionPlacements, orderedDocumentInjections, type DocumentInjectionPlacement } from "./document-injections.ts";
import { asRecord, readString } from "./refs.ts";

export type DeferredInjectionStep =
  | Readonly<{ type: "script"; placement: DocumentInjectionPlacement | "subscription"; requires: readonly ConsentPurpose[];
      code: string; attributes: readonly Readonly<{ name: string; value: string }>[] }>
  | Readonly<{ type: "sandbox"; placement: DocumentInjectionPlacement; requires: readonly ConsentPurpose[]; code: string }>;

const scriptAttributes = new Set(["async", "src", "id", "type", "integrity", "crossorigin", "referrerpolicy", "nonce", "fetchpriority"]);

function deferredScript(element: DefaultTreeAdapterTypes.Element) {
  if (element.tagName !== "script" || element.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
      element.attrs.some(attribute => !scriptAttributes.has(attribute.name) || attribute.namespace)) return;
  const type = element.attrs.find(attribute => attribute.name === "type")?.value.trim().toLowerCase();
  if (type && type !== "text/javascript" && type !== "application/javascript") return;
  const src = element.attrs.find(attribute => attribute.name === "src")?.value.trim();
  const source = src && URL.parse(src, "https://document.invalid/");
  if (src !== undefined && (!source || !["http:", "https:"].includes(source.protocol) ||
      !element.attrs.some(attribute => attribute.name === "async"))) return;
  return {
    attributes: element.attrs.map(({ name, value }) => ({ name, value })),
    code: element.childNodes.map(node => node.nodeName === "#text" && "value" in node ? node.value : "").join(""),
  };
}

export function prepareDeferredDocumentInjections(injections: readonly unknown[]): readonly DeferredInjectionStep[] | undefined {
  const subscriptions: DeferredInjectionStep[] = [];
  const placements: Record<DocumentInjectionPlacement, DeferredInjectionStep[]> = {
    "head-start": [], "head-end": [], "body-start": [], "body-end": [],
  };
  let lastImmediatePlacement = -1;
  let firstDeferredPlacement: number = documentInjectionPlacements.length;
  for (const record of orderedDocumentInjections(injections)) {
    const requirements = record.requiredConsent;
    if (!Object.hasOwn(record, "requiredConsent") || (Array.isArray(requirements) && requirements.length === 0)) {
      if (subscriptions.length && Array.isArray(record.subscriptions) &&
        record.subscriptions.some(item => readString(asRecord(item)?.code))) return;
      for (const item of Array.isArray(record.snippets) ? record.snippets : []) {
        const row = asRecord(item);
        const placement = readString(row?.placement) as DocumentInjectionPlacement;
        if (!readString(row?.code) || !documentInjectionPlacements.includes(placement)) continue;
        if (placements[placement].length) return;
        lastImmediatePlacement = Math.max(lastImmediatePlacement, documentInjectionPlacements.indexOf(placement));
      }
      continue;
    }
    if (!Array.isArray(requirements)) return;
    const requires = consentPurposes.filter(purpose => requirements.includes(purpose));
    if (requires.length !== requirements.length) return;
    for (const item of Array.isArray(record.subscriptions) ? record.subscriptions : []) {
      const code = readString(asRecord(item)?.code);
      if (code) subscriptions.push({ type: "script", placement: "subscription", requires, code, attributes: [] });
    }
    for (const item of Array.isArray(record.snippets) ? record.snippets : []) {
      const row = asRecord(item);
      const code = readString(row?.code);
      if (!code) continue;
      const placement = readString(row?.placement) as DocumentInjectionPlacement;
      if (!documentInjectionPlacements.includes(placement)) return;
      firstDeferredPlacement = Math.min(firstDeferredPlacement, documentInjectionPlacements.indexOf(placement));
      if (row?.sandbox === true) {
        placements[placement].push({ type: "sandbox", placement, requires, code });
        continue;
      }
      const fragment = parseFragment(code);
      for (const node of fragment.childNodes) {
        if (node.nodeName === "#comment" || (node.nodeName === "#text" && "value" in node && !node.value.trim())) continue;
        const script = "tagName" in node && deferredScript(node);
        if (!script) return;
        placements[placement].push({ type: "script", placement, requires, ...script });
      }
    }
  }
  if (lastImmediatePlacement > firstDeferredPlacement) return;
  return [...subscriptions, ...documentInjectionPlacements.flatMap(placement => placements[placement])];
}

export function serializeDeferredDocumentInjections(steps: readonly DeferredInjectionStep[]) {
  return JSON.stringify(steps).replaceAll("<", "\\u003c");
}
