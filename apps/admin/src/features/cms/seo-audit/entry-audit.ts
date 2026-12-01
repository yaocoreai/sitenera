import { experimental_streamedQuery } from "@tanstack/react-query";

import { HttpError } from "@admin/api/http/error";
import { cmsEntryApi } from "@admin/api/modules/cms-entry";
import { seoAuditApi, type PageCheck, type PageVersion } from "@admin/api/modules/seo-audit";

export type AuditScope = { siteId: string; label: string } & (
  | { pageId: string; moduleId?: never }
  | { pageId?: never; moduleId: string }
);
type AuditPage = { id: string; path: string };
export type ScopedAuditRow = {
  page: AuditPage;
  version?: PageVersion;
  result?: PageCheck;
  error?: string;
};

type Report = {
  total: number;
  scanned: number;
  rows: ScopedAuditRow[];
  unavailable?: string;
};
type ScanUpdate = { total: number } | { rows: ScopedAuditRow[]; unavailable?: string };

const entryPageSize = 100;
const concurrentPages = 3;

export const entryAuditKey = (scope: AuditScope) =>
  ["cms", "entry-seo-audit", scope.siteId, scope.moduleId !== undefined ? "module" : "page", scope.moduleId ?? scope.pageId];

export function auditErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Request failed";
}

export function rowFindings(row: ScopedAuditRow) {
  return row.result?.issues ?? (row.error ? [{ rule: "Request failed", evidence: row.error }] : []);
}

export async function inspectVersion(page: AuditPage, version: PageVersion, signal?: AbortSignal): Promise<ScopedAuditRow | undefined> {
  try {
    return { page, version, result: await seoAuditApi.inspect(page.id, version.url, signal) };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof HttpError && error.code === "audit_outside_scope") return;
    return { page, version, error: auditErrorMessage(error) };
  }
}

async function inspectPage(page: AuditPage, signal: AbortSignal): Promise<ScanUpdate> {
  let versions: PageVersion[];
  try {
    versions = await seoAuditApi.versions(page.id, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof HttpError && error.code === "audit_outside_scope") {
      return { rows: [], unavailable: error.message };
    }
    return { rows: [{ page, error: auditErrorMessage(error) }] };
  }

  const rows: ScopedAuditRow[] = [];
  for (const version of versions) {
    signal.throwIfAborted();
    const row = await inspectVersion(page, version, signal);
    if (row) rows.push(row);
  }
  return { rows };
}

async function listAuditPages(scope: AuditScope, signal: AbortSignal): Promise<AuditPage[]> {
  if (scope.moduleId === undefined) return [{ id: scope.pageId, path: scope.label }];
  const moduleId = scope.moduleId;
  const pages = new Map<string, AuditPage>();
  let page = 1;
  let total: number;
  do {
    const entries = await cmsEntryApi.list({ moduleId, page, pageSize: entryPageSize, status: "active" }, signal);
    for (const entry of entries.items) {
      if (entry.page?.status === "active") {
        pages.set(entry.page.id, { id: entry.page.id, path: entry.page.fullPath });
      }
    }
    total = entries.total;
    page++;
  } while ((page - 1) * entryPageSize < total);
  return [...pages.values()];
}

export function entryAuditQuery(scope: AuditScope) {
  return experimental_streamedQuery<ScanUpdate, Report>({
    initialValue: { total: 0, scanned: 0, rows: [] },
    async *streamFn({ signal }) {
      const pages = await listAuditPages(scope, signal);
      yield { total: pages.length };
      for (let offset = 0; offset < pages.length; offset += concurrentPages) {
        signal.throwIfAborted();
        const batch = pages.slice(offset, offset + concurrentPages);
        for (const update of await Promise.all(batch.map((page) => inspectPage(page, signal)))) {
          yield update;
        }
      }
    },
    reducer: (report, update) => "total" in update ? { ...report, total: update.total } : {
      total: report.total,
      scanned: report.scanned + 1,
      rows: [...report.rows, ...update.rows],
      unavailable: report.unavailable ?? update.unavailable,
    },
  });
}
