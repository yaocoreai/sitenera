import { requestService } from "../http/function";

export type AuditRun = { id: string; state: "running" | "failed" | "cancelled" | "complete"; started_at: string; completed_at: string | null; total: number; failure: string | null };
export type AuditSummary = AuditRun & { checked: number; affected: number; matched?: number; findings: number };
export type AuditItem = { ordinal: number; url: string; openUrl?: string; kind: string; checked_at: string | null; title: string | null; status_code: number | null; findings: { rule: string; evidence: string }[] };
export type PageVersion = { locale: string; url: string; openUrl?: string };
export type PageCheck = { status: number | null; title: string; issues: AuditItem["findings"] };
const path = "admin/cms-seo-audit/";
export type ConfigurationKey = "site" | "domains" | "indexnow" | "templates" | "injections" | "redirects" | "languages" | "theme" | "home" | "seo" | "manifest" | "consent" | "merchant" | "comments";
type ConfigurationCheck = { key: ConfigurationKey; status: "healthy" | "issue" | "off"; items: string[]; moduleId?: string };
export const seoAuditApi = {
  configuration: () => requestService<ConfigurationCheck[]>("GET", path + "configuration"),
  overview: () => requestService<{ current: (AuditRun & { rechecking: boolean; recheckFailed: boolean; pages: number; scanned: number; score: number | null }) | null; checks: { rule: string; count: number; review?: boolean; siteOnly: boolean }[] }>("GET", path + "overview"),
  details: (page: number, rule: string) => requestService<{run: AuditSummary | null; items: AuditItem[]}>("GET", path + "details", { page, rule }),
  versions: (pageId: string, signal?: AbortSignal) => requestService<PageVersion[]>("GET", path + "versions", { pageId }, { signal }),
  inspect: (pageId: string, url: string, signal?: AbortSignal) => requestService<PageCheck>("POST", path + "inspect", { pageId, url }, { signal }),
  start: () => requestService<{id: string}>("POST", path + "start"),
  cancel: (id: string) => requestService<{id: string}>("POST", path + "cancel", { id }),
  recheckUrl: (url: string) => requestService("POST", path + "recheck-url", { url }),
};
