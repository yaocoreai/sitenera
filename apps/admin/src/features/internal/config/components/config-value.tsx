import { useQuery } from "@tanstack/react-query";

import { CodeEditor } from "@admin/common/editor/codemirror";
import { formatConfigValue, type ConfigRecord } from "../lib/config";
import { configApi } from "@admin/api/modules/config";
import { t, msg } from "@admin/common/i18n";

export function ConfigExpandedValue({ record }: { record: ConfigRecord }) {
  const query = useQuery({
    queryKey: ["internal", "config", "read", record.key, record.version],
    queryFn: () => configApi.read(record.key),
  });
  const value = formatConfigValue(query.data?.value) ?? "";

  if (query.isPending) {
    return <p className="text-sm text-muted-foreground">{t("Reading config value…")}</p>;
  }

  if (query.isError && query.data === undefined) {
    const message = query.error instanceof Error ? query.error.message : msg("Failed to read config");
    return <p className="text-sm text-destructive">{t(message)}</p>;
  }

  return (
    <CodeEditor
      className="w-full min-w-0"
      value={value}
      language="json"
      mode="readonly"
      height={220}
      minHeight={120}
      wordWrap
    />
  );
}
