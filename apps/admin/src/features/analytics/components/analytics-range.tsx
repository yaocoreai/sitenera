import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";

import { Input } from "@admin/common/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@admin/common/ui/select";
import { readStoredRange, shiftDate, storeRange } from "../lib/format";
import { t } from "@admin/common/i18n";

const presetDays = [7, 28, 90] as const;
type PresetDays = typeof presetDays[number];

export function RangeControls({
  from,
  to,
  timeZone,
  rollingDays,
  onChange,
}: {
  from: string;
  to: string;
  timeZone: string;
  rollingDays?: PresetDays | null;
  onChange: (range: { from: string; to: string }, days?: PresetDays) => void;
}) {
  const presets = [
    { days: 7, label: "7 days", from: shiftDate(-6, timeZone), to: shiftDate(0, timeZone) },
    { days: 28, label: "28 days", from: shiftDate(-27, timeZone), to: shiftDate(0, timeZone) },
    { days: 90, label: "90 days", from: shiftDate(-89, timeZone), to: shiftDate(0, timeZone) },
  ] as const;
  const preset = presets.find(item => rollingDays === undefined ? item.from === from && item.to === to : item.days === rollingDays);
  return (
    <div className="contents">
      <Select
        value={preset?.label ?? ""}
        onValueChange={(label) => {
          const next = presets.find((item) => item.label === label);
          if (next) onChange({ from: next.from, to: next.to }, next.days);
        }}
      >
        <SelectTrigger aria-label={t("Date range")} className="w-28">
          <SelectValue placeholder={t("Custom")} />
        </SelectTrigger>
        <SelectContent align="end">
          {presets.map((item) => (
            <SelectItem key={item.label} value={item.label}>{t(item.label)}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
        <Input aria-label={t("Start date")} className="min-w-0 flex-1 sm:w-36 sm:flex-none" type="date" value={from} onChange={(event) => onChange({ from: event.target.value, to })} />
        <span className="shrink-0 text-sm text-muted-foreground">{t("to")}</span>
        <Input aria-label={t("End date")} className="min-w-0 flex-1 sm:w-36 sm:flex-none" type="date" value={to} onChange={(event) => onChange({ from, to: event.target.value })} />
        <span className="shrink-0 text-xs text-muted-foreground">{timeZone}</span>
      </div>
    </div>
  );
}

export function useAnalyticsRange(ready: boolean, timeZone: string, rolling = false) {
  const [params, setParams] = useSearchParams();
  const [clock, setClock] = useState(() => new Date());
  const days = rolling ? presetDays.find(value => String(value) === params.get("days")) : undefined;
  const from = days ? shiftDate(1 - days, timeZone, clock) : params.get("from") ?? "";
  const to = days ? shiftDate(0, timeZone, clock) : params.get("to") ?? "";
  useEffect(() => {
    if (!ready || !rolling) return;
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      const now = new Date();
      const today = shiftDate(0, timeZone, now);
      setClock(previous => shiftDate(0, timeZone, previous) === today ? previous : now);
    };
    tick();
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, [ready, rolling, timeZone]);
  useEffect(() => {
    if (!ready) return;
    if (isDate(from) && isDate(to)) {
      storeRange({ from, to, days });
      const extra = [...params.keys()].some(key => key !== "from" && key !== "to" && !(days && key === "days"));
      if (extra || params.get("from") !== from || params.get("to") !== to) {
        setParams({ from, to, ...(days ? { days: String(days) } : {}) }, { replace: true });
      }
      return;
    }
    const stored = readStoredRange();
    const defaultDays = rolling && presetDays.find(value => value === (stored ? stored.days : 7));
    const dates = stored ?? { from: shiftDate(-6, timeZone), to: shiftDate(0, timeZone) };
    setParams({ from: dates.from, to: dates.to, ...(defaultDays ? { days: String(defaultDays) } : {}) }, { replace: true });
  }, [days, from, params, ready, rolling, setParams, timeZone, to]);
  return {
    from,
    to,
    rollingDays: rolling ? days ?? null : undefined,
    ready: isDate(from) && isDate(to),
    setRange(range: { from: string; to: string }, nextDays?: PresetDays) {
      if (!isDate(range.from) || !isDate(range.to)) return;
      const next = { from: range.from, to: range.to };
      storeRange({ ...next, days: rolling ? nextDays : undefined });
      if (rolling && nextDays) setClock(new Date());
      setParams({ ...next, ...(rolling && nextDays ? { days: String(nextDays) } : {}) });
    },
  };
}

function isDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}
