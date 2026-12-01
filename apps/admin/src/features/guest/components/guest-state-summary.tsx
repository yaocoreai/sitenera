import { useRef } from "react";

import type { GuestSessionSummary, GuestSessionState } from "@admin/api/modules/guest";
import { cn } from "@admin/common/utils/style";
import { guestSessionStateLabel, guestSessionStates } from "../lib/guest";
import { t } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

export function GuestStateSummary({
  counts,
  scope,
  active,
  disabled = false,
  onSelect,
}: {
  counts: GuestSessionSummary | undefined;
  scope: string;
  active: GuestSessionState | "";
  disabled?: boolean;
  onSelect: (state: GuestSessionState) => void;
}) {
  const retained = useRef<{ scope: string; counts: GuestSessionSummary } | null>(null);
  if (counts) retained.current = { scope, counts };
  const shown = retained.current?.scope === scope ? retained.current.counts : undefined;
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-3 gap-3">
        {guestSessionStates.map((state) => {
          const selected = active === state;
          const count = shown?.[state];
          const label = t(guestSessionStateLabel(state));
          return (
            <button
              key={state}
              type="button"
              aria-pressed={selected}
              aria-label={count == null ? t("{label}. Show these rows.", { label: label }) : t("{label}, {count}. Show these rows.", { label: label, count: count })}
              disabled={disabled}
              onClick={() => onSelect(state)}
              className={cn(
                "rounded-lg border bg-card p-4 text-left transition-colors disabled:opacity-60",
                selected ? "border-primary bg-primary/5" : "hover:bg-muted/40",
              )}
            >
              <div className="text-sm text-muted-foreground">{label}</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums">{count == null ? "—" : formatCompactCount(count)}</div>
            </button>
          );
        })}
      </div>
      <p className="text-sm text-muted-foreground">{t("Select a state to list those sessions, then revoke that selection.")}</p>
    </div>
  );
}
