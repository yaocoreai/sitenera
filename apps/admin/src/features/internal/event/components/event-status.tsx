import { t, msg } from "@admin/common/i18n";
import { Badge } from "@admin/common/ui/badge";

const failed = new Set([
  "dispatch_failed",
  "consume_failed",
  "dead_letter",
  "unknown_outcome",
  "failed",
]);

const labels: Record<string, string> = {
  total: msg("Total"),
  recorded: msg("Recorded"),
  dispatching: msg("Dispatching"),
  dispatched: msg("Dispatched"),
  dispatch_failed: msg("Dispatch failed"),
  running: msg("Running"),
  completed: msg("Completed"),
  consume_failed: msg("Consume failed"),
  dead_letter: msg("Dead letter"),
  unknown_outcome: msg("Unknown outcome"),
  failed: "Failed",
};

export function eventStatusLabel(value: string) {
  if (value === "all") return msg("All");
  return labels[value] ?? value;
}

export function EventStatus({ value }: { value: string }) {
  return (
    <Badge variant={failed.has(value) ? "destructive" : value === "completed" ? "default" : "secondary"}>
      {t(eventStatusLabel(value))}
    </Badge>
  );
}
