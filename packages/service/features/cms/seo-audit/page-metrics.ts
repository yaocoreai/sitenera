import type { Finding, Signals } from "./inspect.ts";

export const titleLengthRange = { min: 15, max: 70 };
export const descriptionLengthRange = { min: 100, max: 160 };
export const htmlResponseTimeLimit = 1000;

function outOfRange(length: number, { min, max }: { min: number; max: number }) {
  return length > 0 && (length < min || length > max);
}

function lengthEvidence(length: number, { min, max }: { min: number; max: number }) {
  return `${length} characters (editorial range ${min}–${max})`;
}

export function pageMetricFindings(signals?: Signals | null): Finding[] {
  if (!signals?.indexable) return [];
  const findings: Finding[] = [];
  if (outOfRange(signals.titleLength, titleLengthRange)) {
    findings.push({ rule: "Review title length", evidence: lengthEvidence(signals.titleLength, titleLengthRange) });
  }
  if (outOfRange(signals.descriptionLength, descriptionLengthRange)) {
    findings.push({ rule: "Review description length", evidence: lengthEvidence(signals.descriptionLength, descriptionLengthRange) });
  }
  if (signals.responseMs > htmlResponseTimeLimit) {
    findings.push({ rule: "Review HTML response time", evidence: `${signals.responseMs} ms (single HTML request)` });
  }
  return findings;
}
