import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { searchPerformanceApi, type SearchLandingPage } from "@admin/api/modules/analytics";
import { AppDataView } from "@admin/common/data";
import { msg, useT } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { formatCompactCount } from "@admin/common/utils/format";
import { queryKey } from "./connection-forms";

export function LandingPages({ keyword }: { keyword: string }) {
  const t = useT();
  const [page, setPage] = useState(1);
  const report = useQuery({
    queryKey: [...queryKey, "landing-pages", keyword, page],
    queryFn: () => searchPerformanceApi.landingPages(keyword, page),
    staleTime: 60_000,
    retry: false,
  });
  const data = report.data;
  return <section className="grid min-w-0 gap-3">
    <p className="text-sm text-muted-foreground">Google Search Console{data && ` · ${data.from} – ${data.to}`}</p>
    <AppDataView<never, SearchLandingPage> table={{
      data: data?.items ?? [], getRowId: row => row.url,
      isLoading: report.isLoading, isError: report.isError, errorMessage: report.error?.message,
      emptyMessage: data?.configured === false ? msg("Connect Google Search Console to view landing pages.") : msg("No data in this range"),
      columns: [
        { accessorKey: "url", header: t("Page"), cell: ({ row }) => <a className="break-all underline" href={row.original.url} target="_blank" rel="noreferrer">{row.original.url}</a> },
        { accessorKey: "clicks", header: t("Clicks"), cell: ({ row }) => formatCompactCount(row.original.clicks) },
        { accessorKey: "impressions", header: t("Impressions"), cell: ({ row }) => formatCompactCount(row.original.impressions) },
        { accessorKey: "ctr", header: t("CTR"), cell: ({ row }) => (100 * row.original.ctr).toFixed(1) + "%" },
        { accessorKey: "position", header: t("Average position"), cell: ({ row }) => row.original.position.toFixed(1) },
      ],
    }}/>
    {(page > 1 || data?.hasMore) && <div className="flex justify-end gap-2">
      <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>{t("Previous page")}</Button>
      <Button variant="outline" size="sm" disabled={!data?.hasMore} onClick={() => setPage(page + 1)}>{t("Next page")}</Button>
    </div>}
  </section>;
}
