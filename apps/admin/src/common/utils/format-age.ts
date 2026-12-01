import { t } from "@admin/common/i18n";

export function formatAge(value: string | null) {
  if (!value) return "—";
  const delta = Date.now() - Date.parse(value);
  if (!Number.isFinite(delta)) return "—";
  if (delta < 0) return t("<1m");
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 1) return t("<1m");
  if (minutes < 60) return t("{minutes}m", { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return t("{hours}h", { hours });
  return t("{days}d", { days: Math.floor(hours / 24) });
}
