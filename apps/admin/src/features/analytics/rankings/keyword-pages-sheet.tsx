import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { cmsSeoApi, type KeywordPage } from "@admin/api/modules/cms-seo";
import { AppDataView } from "@admin/common/data";
import { msg, useT } from "@admin/common/i18n";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { publicPageHref, useCmsSite } from "@admin/features/cms/public";

import { LandingPages } from "./landing-pages";

export function KeywordPagesSheet({ keyword, close, children, report = msg("Search performance") }: {
  keyword: string; close: () => void; children: ReactNode; report?: string;
 }) {
  const t = useT();
  return <PageSheet open onOpenChange={open => { if (!open) close(); }} size="browser" title={keyword}
    description={t(report === "Ranking history" ? msg("Ranking history and matching pages for this keyword.") : msg("Search performance and matching pages for this keyword."))}
    bodyClassName="px-4 pb-6 sm:px-6" headerClassName="sm:px-6">
    <Tabs defaultValue="report" className="min-w-0 gap-4">
      <TabsList className="self-center" aria-label={keyword}>
        <TabsTrigger value="report">{t(report)}</TabsTrigger>
        {report === "Search performance" && <TabsTrigger value="landing">{t("GSC landing pages")}</TabsTrigger>}
        <TabsTrigger value="pages">{t("Matching pages")}</TabsTrigger>
      </TabsList>
      <TabsContent value="report" className="min-w-0">{children}</TabsContent>
      {report === "Search performance" && <TabsContent value="landing"><LandingPages keyword={keyword}/></TabsContent>}
      <TabsContent value="pages"><MatchingPages keyword={keyword}/></TabsContent>
    </Tabs>
  </PageSheet>;
}

function MatchingPages({ keyword }: { keyword: string }) {
  const t = useT();
  const [page, setPage] = useState(1);
  const { activeSite } = useCmsSite();
  const report = useQuery({ queryKey: ["cms-seo", "keyword-pages", keyword, page], queryFn: () => cmsSeoApi.keywordPages(keyword, page) });
  const data = report.data;
  return <AppDataView<never,KeywordPage> table={{
      data: data?.items ?? [], getRowId: row => JSON.stringify([row.path, row.locale]),
      isLoading: report.isLoading, isError: report.isError, errorMessage: report.error?.message,
      emptyMessage: msg("No matching pages."), columns: [
        { accessorKey: "path", header: t("Page"), cell: ({ row: { original } }) => {
          const url = activeSite && publicPageHref(original.path, original.locale, activeSite);
          return <div>{original.title && <div>{original.title}</div>}{url
            ? <a className="underline break-all" href={url} target="_blank" rel="noreferrer">{original.path}</a> : original.path}</div>;
        } },
        { accessorKey: "module", header: t("Module") },
        { accessorKey: "locale", header: t("Language") },
      ],
    }} pagination={data && data.total > 0 ? { page, pageSize: data.pageSize, pageSizeOptions: [data.pageSize], total: data.total,
      totalPages: Math.ceil(data.total / data.pageSize), onPageChange: setPage } : undefined}/>;
}
