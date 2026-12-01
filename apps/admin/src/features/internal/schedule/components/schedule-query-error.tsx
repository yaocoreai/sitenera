import { TriangleAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { t } from "@admin/common/i18n";


export function ScheduleQueryError({ error, title }: { error: unknown; title: string }) {
  if (!error) return null;
  return (
    <Alert variant="destructive">
      <TriangleAlert />
      <AlertTitle>{t(title)}</AlertTitle>
      <AlertDescription>
        {error instanceof Error ? t(error.message) : t("The Service request failed.")}
      </AlertDescription>
    </Alert>
  );
}
