import { useRef } from "react";

import type { MemberAccountStatus, MemberAccountSummary, MemberSessionState, MemberSessionSummary } from "@admin/api/modules/member";
import { cn } from "@admin/common/utils/style";
import { memberAccountStatuses, memberSessionStateLabel, memberSessionStates, memberStatusLabel } from "../lib/member";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";


export function MemberStatusSummary({
  counts,
  scope,
  active,
  disabled = false,
  onSelect,
}: {
  counts: MemberAccountSummary | undefined;
  scope: string;
  active: MemberAccountStatus | "";
  disabled?: boolean;
  onSelect: (status: MemberAccountStatus) => void;
}) {
  const retained = useRef<{ scope: string; counts: MemberAccountSummary } | null>(null);
  if (counts) retained.current = { scope, counts };
  const shown = retained.current?.scope === scope ? retained.current.counts : undefined;
  return (
    <CountSummary
      items={memberAccountStatuses.map((status) => ({
        key: status,
        label: memberStatusLabel(status),
        count: shown?.[status],
        selected: active === status,
      }))}
      hint={msg("Select a status to list those accounts, then set that selection.")}
      disabled={disabled}
      onSelect={(key) => onSelect(key as MemberAccountStatus)}
    />
  );
}

export function MemberStateSummary({
  counts,
  scope,
  active,
  disabled = false,
  onSelect,
}: {
  counts: MemberSessionSummary | undefined;
  scope: string;
  active: MemberSessionState | "";
  disabled?: boolean;
  onSelect: (state: MemberSessionState) => void;
}) {
  const retained = useRef<{ scope: string; counts: MemberSessionSummary } | null>(null);
  if (counts) retained.current = { scope, counts };
  const shown = retained.current?.scope === scope ? retained.current.counts : undefined;
  return (
    <CountSummary
      items={memberSessionStates.map((state) => ({
        key: state,
        label: memberSessionStateLabel(state),
        count: shown?.[state],
        selected: active === state,
      }))}
      hint="Select a state to list those sessions, then revoke that selection."
      disabled={disabled}
      onSelect={(key) => onSelect(key as MemberSessionState)}
    />
  );
}

function CountSummary({
  items,
  hint,
  disabled,
  onSelect,
}: {
  items: readonly { key: string; label: string; count: number | undefined; selected: boolean }[];
  hint: string;
  disabled: boolean;
  onSelect: (key: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className={cn("grid gap-3", items.length === 2 ? "grid-cols-2" : "grid-cols-3")}>
        {items.map((item) => {
          const label = t(item.label);
          return (
          <button
            key={item.key}
            type="button"
            aria-pressed={item.selected}
            aria-label={item.count == null ? t("{label}. Show these rows.", { label }) : t("{label}, {count}. Show these rows.", { label, count: item.count })}
            disabled={disabled}
            onClick={() => onSelect(item.key)}
            className={cn(
              "rounded-lg border bg-card p-4 text-left transition-colors disabled:opacity-60",
              item.selected ? "border-primary bg-primary/5" : "hover:bg-muted/40",
            )}
          >
            <div className="text-sm text-muted-foreground">{label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{item.count == null ? "—" : formatCompactCount(item.count)}</div>
          </button>
          );
        })}
      </div>
      <p className="text-sm text-muted-foreground">{t(hint)}</p>
    </div>
  );
}
