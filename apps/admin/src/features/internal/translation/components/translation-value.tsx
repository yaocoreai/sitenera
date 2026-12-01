import { useQuery } from "@tanstack/react-query";

import { CodeEditor } from "@admin/common/editor/codemirror";
import { formatTranslationValue, type TranslationRecord } from "../lib/translation";
import { translationApi } from "@admin/api/modules/translation";
import { t, msg } from "@admin/common/i18n";

export function TranslationExpandedValue({ record }: { record: TranslationRecord }) {
  const query = useQuery({
    queryKey: ["internal", "translation", "read", record.locale, record.key, record.revision],
    queryFn: () => translationApi.read(record.key, record.locale),
  });
  const value = formatTranslationValue(query.data?.value);
  const version = query.data?.sourceVersion ?? "—";
  const origin = query.data?.origin ?? "—";

  if (query.isPending) {
    return <p className="text-sm text-muted-foreground">{t("Reading translation value…")}</p>;
  }

  if (query.isError && query.data === undefined) {
    const message = query.error instanceof Error ? query.error.message : msg("Failed to read translation");
    return <p className="text-sm text-destructive">{t(message)}</p>;
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        {t("Source version {version}. Origin {origin}.", { version: version, origin: origin })}
      </p>
      <CodeEditor
        className="w-full min-w-0"
        value={value}
        language="json"
        mode="readonly"
        height={220}
        minHeight={120}
        wordWrap
      />
    </div>
  );
}
