import { t, msg } from "@admin/common/i18n";
import { Badge } from "@admin/common/ui/badge";

const failed = new Set(["failed", "consume_failed", "unknown_outcome"]);

const labels: Record<string, string> = {
  total: msg("Total"),
  running: msg("Running"),
  completed: msg("Completed"),
  failed: "Failed",
  consume_failed: msg("Consume failed"),
  unknown_outcome: msg("Unknown outcome"),
};

export function scheduleStatusLabel(value: string) {
  if (value === "all") return msg("All");
  return labels[value] ?? value;
}

export function ScheduleStatus({ value }: { value: string }) {
  return (
    <Badge variant={failed.has(value) ? "destructive" : value === "completed" ? "default" : "secondary"}>
      {t(scheduleStatusLabel(value))}
    </Badge>
  );
}
