import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { CodeEditor } from "@admin/common/editor/codemirror";
import { cacheApi } from "@admin/api/modules/cache";
import { t, msg } from "@admin/common/i18n";

function formatCacheValue(value: string) {
  try {
    return { text: JSON.stringify(JSON.parse(value), null, 2), language: "json" as const };
  } catch {
    return { text: value, language: "plaintext" as const };
  }
}

export function CacheExpandedValue({ cacheKey }: { cacheKey: string }) {
  const query = useQuery({
    queryKey: ["internal", "cache", "read", cacheKey],
    queryFn: () => cacheApi.read(cacheKey),
  });
  const raw = typeof query.data?.value === "string" ? query.data.value : "";
  const formatted = useMemo(() => formatCacheValue(raw), [raw]);

  if (query.isPending) {
    return <p className="text-sm text-muted-foreground">{t("Reading cache value…")}</p>;
  }

  if (query.isError && query.data === undefined) {
    const message = query.error instanceof Error ? query.error.message : msg("Failed to read cache");
    return <p className="text-sm text-destructive">{t(message)}</p>;
  }

  return (
    <CodeEditor
      className="w-full min-w-0"
      value={formatted.text}
      language={formatted.language}
      mode="readonly"
      height={220}
      minHeight={120}
      wordWrap
    />
  );
}
