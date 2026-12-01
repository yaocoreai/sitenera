import { fetch as workerFetch } from "./workers-entry.ts";

export const consentCountries = ["US", "DE", "CH"] as const;

export function renderWorkersPublicPage(environment: Readonly<Record<string, unknown>>, input: RequestInfo | URL, country: string, init?: RequestInit) {
  return workerFetch(new Request(input, { ...init, cf: { country } } as RequestInit), environment);
}
