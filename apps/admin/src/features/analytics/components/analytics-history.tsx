import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { analyticsApi } from "@admin/api/modules/analytics";
import { t } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { Input } from "@admin/common/ui/input";

export function AnalyticsHistory() {
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState("");
  const [page, setPage] = useState(1);
  const { data, isError, isFetching } = useQuery({
    queryKey: ["analytics-history", day, page],
    queryFn: () => analyticsApi.history(day, page),
    enabled: open && Boolean(day),
    retry: false,
  });
  const rows = data?.available ? data.rows : [];
  return (
    <details className="rounded-lg border p-4" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">{t("Historical traffic events")}</summary>
      <div className="mt-4 space-y-3">
        <label className="flex flex-wrap items-center gap-2 text-sm">
          {t("Date (UTC)")}
          <Input className="w-auto" type="date" value={day} onChange={event => {
            setDay(event.target.value);
            setPage(1);
          }} />
        </label>
        {isFetching && <p role="status">{t("Loading…")}</p>}
        {isError && <p role="alert">{t("Could not load historical traffic events.")}</p>}
        {data?.available === false && <p>{t("Historical traffic is unavailable.")}</p>}
        {data?.available && !rows.length && <p>{t("No historical events for this date.")}</p>}
        <ul className="divide-y">
          {rows.map((row, index) => (
            <li key={index} className="py-2 text-sm">
              <details>
                <summary className="cursor-pointer break-all">
                  <time>{row.timestamp} UTC</time> · {row.event} · {row.path}
                </summary>
                <pre className="mt-2 whitespace-pre-wrap break-all text-xs">{JSON.stringify(row, null, 2)}</pre>
              </details>
            </li>
          ))}
        </ul>
        {data?.available && data.pages > 1 && (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("Previous")}</Button>
            <span className="text-sm">{page} / {data.pages}</span>
            <Button size="sm" variant="outline" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>{t("Next")}</Button>
          </div>
        )}
      </div>
    </details>
  );
}
