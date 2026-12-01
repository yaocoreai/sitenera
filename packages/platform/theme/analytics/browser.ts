import { hasPaidClickId, readAnalyticsAcquisition } from "./campaign.ts";
import { normalizeAnalyticsPath } from "./path.ts";
import { analyticsSessionStorageKey, clearAnalyticsSession, continueAnalyticsSession, mergeAnalyticsSession, recallAnalyticsSession, type AnalyticsSessionState } from "./session.ts";

const analyticsEngagementMsMax = 3_600_000;

const namedSearchFields = ["q", "query", "s", "search"];

export function analyticsSearchField(role: string, fields: readonly { name: string; type: string; value: string }[]) {
  const text = fields.filter((field) => {
    const type = field.type.trim().toLowerCase() || "text";
    return type === "text" || type === "search";
  });
  if (role === "search") return text[0];
  return text.find((field) => namedSearchFields.includes(field.name));
}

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

export type StartAnalyticsOptions = Readonly<{
  endpoint: string;
  allowed: boolean;
  startedAt?: number;
}>;

type CollectResponse = Readonly<{
  sessionStartDay?: string;
  sessionStartedAt?: number;
  source?: string;
  medium?: string;
  campaign?: string;
  channel?: string;
}>;

export function startAnalytics(options: StartAnalyticsOptions) {
  if (typeof window === "undefined") return () => undefined;
  if (!options.allowed) {
    clearAnalyticsSession();
    return () => undefined;
  }
  const path = normalizeAnalyticsPath(window.location.pathname);
  if (!path) return () => undefined;
  const now = options.startedAt ?? Date.now();
  const session: {
    id: string;
    startedAt: number;
    lastSeenAt: number;
    pageSequence: number;
    engaged: boolean;
    sessionStartDay: string;
    sessionStartedAt: number;
    source: string;
    medium: string;
    campaign: string;
    channel: string;
  } = { ...continueAnalyticsSession(readSession(), now, () => crypto.randomUUID()) };
  const pageviewId = crypto.randomUUID();
  const acquisition = session.pageSequence === 1
    ? readAnalyticsAcquisition({
      search: window.location.search,
      referrer: document.referrer,
      clickId: hasPaidClickId(window.location.search),
    })
    : { source: session.source, medium: session.medium, campaign: session.campaign, referrerHost: "" };
  let visibleSince = document.visibilityState === "visible" ? now : 0;
  let pendingMs = 0;
  let sentEngagement = 0;
  let markedEngaged = session.engaged;
  let stopped = false;
  const crossedPages = !markedEngaged && session.pageSequence >= 2 && Boolean(session.sessionStartDay);
  saveSession(session);
  const write = (engagementMs: number, engaged: boolean, fromHide = false) => {
    const nonce = crypto.randomUUID();
    const body = JSON.stringify({
      nonce,
      sessionId: session.id,
      pageviewId,
      path,
      pageSequence: session.pageSequence,
      engagementMs,
      engaged: engaged ? 1 : 0,
      source: session.pageSequence === 1 ? acquisition.source : session.source,
      medium: session.pageSequence === 1 ? acquisition.medium : session.medium,
      campaign: session.pageSequence === 1 ? acquisition.campaign : session.campaign,
      referrerHost: session.pageSequence === 1 ? acquisition.referrerHost : "",
      clickId: session.pageSequence === 1 && hasPaidClickId(window.location.search),
      locale: analyticsLocale(document.documentElement.lang || ""),
      sessionStartDay: session.sessionStartDay,
      sessionStartedAt: session.sessionStartedAt,
      channel: session.channel,
      leave: fromHide,
      screen: screenBucket(),
      ...(pageEntryId() ? { entryId: pageEntryId() } : {}),
    });
    if (analyticsCollectTransport(engagementMs, fromHide) === "fetch") {
      void fetch(options.endpoint, { method: "POST", body, credentials: "same-origin", keepalive: true })
        .then(async (response) => {
          if (!response.ok) return;
          const { data: payload } = await response.json() as { data?: CollectResponse };
          if (!payload || stopped) return;
          if (session.pageSequence === 1 && payload.sessionStartDay) session.sessionStartDay = payload.sessionStartDay;
          if (session.pageSequence === 1 && payload.sessionStartedAt) session.sessionStartedAt = payload.sessionStartedAt;
          if (session.pageSequence === 1 && payload.channel) {
            session.source = payload.source ?? "";
            session.medium = payload.medium ?? "";
            session.campaign = payload.campaign ?? "";
            session.channel = payload.channel;
          }
          saveSession(session);
        })
        .catch(() => undefined);
      return true;
    }
    const sent = navigator.sendBeacon(options.endpoint, new Blob([body], { type: "text/plain" }));
    if (sent) saveSession(session);
    return sent;
  };
  write(0, crossedPages);
  const onHide = () => {
    const recalled = recallAnalyticsSession(session, readSession());
    session.sessionStartDay = recalled.sessionStartDay;
    session.sessionStartedAt = recalled.sessionStartedAt;
    session.source = recalled.source;
    session.medium = recalled.medium;
    session.campaign = recalled.campaign;
    session.channel = recalled.channel;
    const now = Date.now();
    const input = {
      visibleSince,
      now,
      pendingMs,
      sentEngagement,
      markedEngaged,
      pageSequence: session.pageSequence,
      sessionStartDay: session.sessionStartDay,
    };
    const planned = planAnalyticsHide({ ...input, delivered: false });
    if (planned.extra > 0) session.lastSeenAt = now;
    if (!(planned.reported > 0 || planned.wantEngaged)) {
      visibleSince = 0;
      if (planned.extra > 0) saveSession(session);
      return;
    }
    const settled = planAnalyticsHide({ ...input, delivered: write(planned.reported, planned.wantEngaged, true) });
    pendingMs = settled.pendingMs;
    visibleSince = settled.visibleSince;
    if (!settled.accepted) {
      saveSession(session);
      return;
    }
    sentEngagement = settled.sentEngagement;
    markedEngaged = settled.markedEngaged;
    session.engaged = settled.markedEngaged;
    saveSession(session);
  };
  const onVisible = () => {
    if (!visibleSince) visibleSince = Date.now();
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") onHide();
    else onVisible();
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", onHide);
  const stopInteractions = bindAnalyticsInteractions((kind, action, metric = 0) => {
    const nonce = crypto.randomUUID();
    const body = JSON.stringify({
      nonce,
      sessionId: session.id,
      pageviewId,
      path,
      pageSequence: session.pageSequence,
      engagementMs: 0,
      engaged: 0,
      source: session.source,
      medium: session.medium,
      campaign: session.campaign,
      referrerHost: "",
      clickId: false,
      locale: analyticsLocale(document.documentElement.lang || ""),
      sessionStartDay: session.sessionStartDay,
      sessionStartedAt: session.sessionStartedAt,
      channel: session.channel,
      leave: false,
      screen: screenBucket(),
      ...(pageEntryId() ? { entryId: pageEntryId() } : {}),
      kind,
      action,
      metric,
    });
    void fetch(options.endpoint, { method: "POST", body, credentials: "same-origin", keepalive: true }).catch(() => undefined);
  });
  return () => {
    stopped = true;
    stopInteractions();
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", onHide);
  };
}

export function analyticsPageEntryId(value: string) {
  return /^[0-9a-f-]{36}$/i.test(value) ? value : "";
}

function pageEntryId() {
  return analyticsPageEntryId(document.documentElement.dataset.analyticsEntry ?? "");
}

function screenBucket() {
  const width = window.innerWidth;
  if (!Number.isFinite(width) || width <= 0) return 0;
  if (width < 768) return 1;
  if (width < 1024) return 2;
  if (width < 1440) return 3;
  return 4;
}

export function recordLayoutShift(
  current: Readonly<{ first: number; last: number; total: number; maximum: number }> | undefined,
  time: number,
  value: number,
) {
  const sameWindow = current && time - current.last < 1_000 && time - current.first < 5_000;
  const total = sameWindow ? current.total + value : value;
  return { first: sameWindow ? current.first : time, last: time, total, maximum: Math.max(current?.maximum ?? 0, total) };
}

function bindAnalyticsInteractions(send: (kind: string, action: string, metric?: number) => void) {
  let sent = { interactions: 0, errors: 0 };
  const scrolls = new Set<number>();
  const played = new WeakSet<EventTarget>();
  let vitalsSent = false;
  let lcpTime = 0;
  let layoutShift: ReturnType<typeof recordLayoutShift> | undefined;
  let inpTime = 0;
  const observers: { observer: PerformanceObserver; take: (entry: PerformanceEntry) => void }[] = [];
  const watch = (type: string, take: (entry: PerformanceEntry) => void, init?: PerformanceObserverInit & { durationThreshold?: number }) => {
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) take(entry);
      });
      observer.observe({ type, buffered: true, ...init });
      observers.push({ observer, take });
      return true;
    } catch {
      return false;
    }
  };
  watch("largest-contentful-paint", (entry) => {
    lcpTime = entry.startTime;
  });
  const measuresLayoutShift = typeof PerformanceObserver !== "undefined" &&
    PerformanceObserver.supportedEntryTypes?.includes("layout-shift") && watch("layout-shift", (entry) => {
      const shift = entry as PerformanceEntry & { value?: number; hadRecentInput?: boolean };
      if (!shift.hadRecentInput && typeof shift.value === "number") {
        layoutShift = recordLayoutShift(layoutShift, entry.startTime, shift.value);
      }
    });
  watch("event", (entry) => {
    if (entry.duration > inpTime) inpTime = entry.duration;
  }, { durationThreshold: 40 });
  const emit = (kind: string, action: string, metric = 0) => {
    const name = action.trim().replace(/\s+/g, " ").slice(0, 100);
    if (!name || !takeAnalyticsEventSlot(kind, sent)) return;
    send(kind, name, metric);
  };
  const onClick = (event: Event) => {
    const target = event.target instanceof Element ? event.target.closest("a, button, [data-analytics-action], [data-analytics-conversion], [data-analytics-feature], [data-analytics-share], [data-analytics-search-result]") : null;
    if (!(target instanceof HTMLElement) || target.closest("[data-consent], [data-consent-bar]")) return;
    const feature = target.getAttribute("data-analytics-feature");
    if (feature) {
      const outcome = target.getAttribute("data-analytics-outcome");
      emit("feature", outcome === "success" || outcome === "failure" ? `${feature}:${outcome}` : feature);
      return;
    }
    const conversion = target.getAttribute("data-analytics-conversion");
    if (conversion) {
      emit("conversion", conversion);
      return;
    }
    const share = target.getAttribute("data-analytics-share");
    if (share) {
      emit("share", share);
      return;
    }
    const result = target.getAttribute("data-analytics-search-result");
    if (result) {
      emit("search-click", result);
      return;
    }
    if (target instanceof HTMLAnchorElement) {
      const href = target.getAttribute("href") ?? "";
      if (isDownloadHref(href)) {
        emit("download", fileLabel(href));
        return;
      }
      const external = externalHost(href);
      if (external) {
        emit("external", external);
        return;
      }
    }
    emit("click", target.getAttribute("data-analytics-action") || target.getAttribute("aria-label") || target.textContent || "click");
  };
  const onSubmit = (event: Event) => {
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    if (form.hasAttribute("data-survey-root")) return;
    const field = analyticsSearchField(form.getAttribute("role") ?? "", [...form.querySelectorAll("input")].map((input) => ({
      name: input.getAttribute("name") ?? "",
      type: input.getAttribute("type") ?? "",
      value: input.value,
    })));
    const classified = classifyAnalyticsForm({
      role: form.getAttribute("role") ?? "",
      fieldName: field?.name ?? "",
      fieldValue: field?.value ?? "",
      emptyMarked: form.hasAttribute("data-analytics-search-empty") || document.querySelector("[data-analytics-search-empty]") !== null,
      conversion: form.getAttribute("data-analytics-conversion") ?? "",
      formName: form.getAttribute("name") ?? "",
    });
    if (!classified) return;
    emit(classified.kind, classified.action);
  };
  const onScroll = () => {
    const height = document.documentElement.scrollHeight - window.innerHeight;
    if (height <= 0) return;
    const ratio = window.scrollY / height;
    for (const mark of [25, 50, 75, 90]) {
      if (ratio < mark / 100 || scrolls.has(mark)) continue;
      scrolls.add(mark);
      emit("scroll", String(mark));
    }
  };
  const onCopy = () => emit("copy", "copy");
  const onPlay = (event: Event) => {
    if (!(event.target instanceof HTMLMediaElement) || played.has(event.target)) return;
    played.add(event.target);
    emit("video", "play");
  };
  const sendVitals = () => {
    if (vitalsSent) return;
    vitalsSent = true;
    for (const { observer, take } of observers) {
      for (const entry of observer.takeRecords()) take(entry);
    }
    const navigation = performance.getEntriesByType("navigation")[0];
    if (navigation instanceof PerformanceNavigationTiming) {
      if (navigation.loadEventEnd > 0) emit("vital", "load", Math.round(navigation.duration));
      if (navigation.responseStatus >= 400) emit("error", String(navigation.responseStatus));
    }
    if (lcpTime > 0) emit("vital", "lcp", Math.max(0, Math.round(lcpTime)));
    if (measuresLayoutShift) emit("vital", "cls-window", Math.round((layoutShift?.maximum ?? 0) * 1000));
    if (inpTime > 0) emit("vital", "inp", Math.max(0, Math.round(inpTime)));
  };
  const onError = () => emit("error", "js");
  const onRejection = () => emit("error", "rejection");
  document.addEventListener("click", onClick, true);
  document.addEventListener("submit", onSubmit, true);
  document.addEventListener("scroll", onScroll, { passive: true });
  document.addEventListener("copy", onCopy);
  document.addEventListener("play", onPlay, true);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  window.addEventListener("pagehide", sendVitals);
  return () => {
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("submit", onSubmit, true);
    document.removeEventListener("scroll", onScroll);
    document.removeEventListener("copy", onCopy);
    document.removeEventListener("play", onPlay, true);
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    window.removeEventListener("pagehide", sendVitals);
    for (const { observer } of observers) observer.disconnect();
  };
}

function isDownloadHref(href: string) {
  const path = href.split("?")[0]?.split("#")[0]?.toLowerCase() ?? "";
  return /\.(pdf|zip|csv|docx?|xlsx?|pptx?|mp3|mp4|wav|gz|rar|7z|txt|apk)$/.test(path);
}

function fileLabel(href: string) {
  const path = href.split("?")[0]?.split("#")[0] ?? href;
  const name = path.split("/").pop() || path;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function externalHost(href: string) {
  if (!href || href.startsWith("#") || href.startsWith("javascript:")) return "";
  try {
    const url = new URL(href, window.location.href);
    if (url.protocol === "mailto:" || url.protocol === "tel:") return url.protocol.slice(0, -1);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.host === window.location.host ? "" : url.host;
  } catch {
    return "";
  }
}

function readSession(): AnalyticsSessionState | undefined {
  try {
    const raw = window.localStorage.getItem(analyticsSessionStorageKey);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as AnalyticsSessionState;
    if (!parsed.id || !parsed.lastSeenAt) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function saveSession(session: AnalyticsSessionState) {
  try {
    const merged = mergeAnalyticsSession(readSession(), session);
    if (!merged) return;
    window.localStorage.setItem(analyticsSessionStorageKey, JSON.stringify(merged));
  } catch {
    return undefined;
  }
}
