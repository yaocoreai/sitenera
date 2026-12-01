const analyticsEngagementMsMax = 3_600_000;

export function classifyAnalyticsForm(input: Readonly<{
  role: string;
  fieldName: string;
  fieldValue: string;
  emptyMarked: boolean;
  conversion: string;
  formName: string;
}>) {
  const searching = input.role === "search" || input.fieldName !== "";
  if (searching) {
    const query = input.fieldValue.trim().replace(/\s+/g, " ").slice(0, 100);
    if (!input.fieldName || !query) return undefined;
    return { kind: input.emptyMarked ? "search-empty" : "search", action: query };
  }
  const action = input.conversion.trim() || input.formName.trim() || "form";
  return { kind: "conversion", action: action.replace(/\s+/g, " ").slice(0, 100) };
}

export function takeAnalyticsEventSlot(kind: string, state: { interactions: number; errors: number }) {
  if (kind === "vital") return true;
  if (kind === "error") {
    if (state.errors >= 10) return false;
    state.errors += 1;
    return true;
  }
  if (state.interactions >= 40) return false;
  state.interactions += 1;
  return true;
}

export function analyticsLocale(value: string) {
  const locale = value.trim().toLowerCase();
  return /^[a-z0-9-]{2,35}$/.test(locale) ? locale : "";
}

export function analyticsCollectTransport(engagementMs: number, fromHide: boolean) {
  return fromHide || engagementMs > 0 ? "beacon" : "fetch";
}

export function boundedAnalyticsEngagementMs(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.floor(value), analyticsEngagementMsMax);
}

export function planAnalyticsHide(input: Readonly<{
  visibleSince: number;
  now: number;
  pendingMs?: number;
  sentEngagement: number;
  markedEngaged: boolean;
  pageSequence: number;
  sessionStartDay: string;
  delivered: boolean;
}>) {
  const carried = Number.isFinite(input.pendingMs) && (input.pendingMs ?? 0) > 0 ? input.pendingMs ?? 0 : 0;
  const visible = input.visibleSince ? Math.max(0, input.now - input.visibleSince) : 0;
  const extra = carried + visible;
  const total = input.sentEngagement + extra;
  const reported = boundedAnalyticsEngagementMs(extra);
  const wantEngaged = !input.markedEngaged && Boolean(input.sessionStartDay) && (input.pageSequence >= 2 || total >= 10_000);
  const accepted = input.delivered && (reported > 0 || wantEngaged);
  return {
    extra,
    reported,
    wantEngaged,
    accepted,
    pendingMs: accepted ? 0 : extra,
    visibleSince: 0,
    sentEngagement: accepted ? total : input.sentEngagement,
    markedEngaged: accepted ? input.markedEngaged || wantEngaged : input.markedEngaged,
  };
}

export function analyticsPageEntryId(value: string) {
  return /^[0-9a-f-]{36}$/i.test(value) ? value : "";
}
