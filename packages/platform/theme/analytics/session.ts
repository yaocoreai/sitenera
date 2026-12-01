export const analyticsSessionTimeoutMs = 30 * 60 * 1000;
export const analyticsSessionStorageKey = "sitenera.analytics.session";

export function clearAnalyticsSession() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(analyticsSessionStorageKey);
  } catch {
    return;
  }
}

export type AnalyticsSessionState = Readonly<{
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
}>;

export function continueAnalyticsSession(
  current: AnalyticsSessionState | undefined,
  now: number,
  createId: () => string,
): AnalyticsSessionState {
  if (!current || now - current.lastSeenAt >= analyticsSessionTimeoutMs || now < current.lastSeenAt) {
    return {
      id: createId(),
      startedAt: now,
      lastSeenAt: now,
      pageSequence: 1,
      engaged: false,
      sessionStartDay: "",
      sessionStartedAt: 0,
      source: "",
      medium: "",
      campaign: "",
      channel: "",
    };
  }
  return { ...current, lastSeenAt: now, pageSequence: current.pageSequence + 1 };
}

export function recallAnalyticsSession(
  session: AnalyticsSessionState,
  stored: AnalyticsSessionState | undefined,
): AnalyticsSessionState {
  if (!stored || stored.id !== session.id) return session;
  return {
    ...session,
    sessionStartDay: session.sessionStartDay || stored.sessionStartDay,
    sessionStartedAt: session.sessionStartedAt || stored.sessionStartedAt,
    source: session.source || stored.source,
    medium: session.medium || stored.medium,
    campaign: session.campaign || stored.campaign,
    channel: session.channel || stored.channel,
  };
}

export function mergeAnalyticsSession(
  stored: AnalyticsSessionState | undefined,
  incoming: AnalyticsSessionState,
): AnalyticsSessionState | undefined {
  if (!stored) return incoming;
  if (stored.id !== incoming.id) {
    if (stored.startedAt > incoming.startedAt) return undefined;
    if (stored.startedAt === incoming.startedAt && stored.lastSeenAt > incoming.lastSeenAt) return undefined;
    return incoming;
  }
  return {
    id: stored.id,
    startedAt: Math.min(stored.startedAt, incoming.startedAt),
    lastSeenAt: Math.max(stored.lastSeenAt, incoming.lastSeenAt),
    pageSequence: Math.max(stored.pageSequence, incoming.pageSequence),
    engaged: stored.engaged || incoming.engaged,
    sessionStartDay: incoming.sessionStartDay || stored.sessionStartDay,
    sessionStartedAt: incoming.sessionStartedAt || stored.sessionStartedAt,
    source: incoming.source || stored.source,
    medium: incoming.medium || stored.medium,
    campaign: incoming.campaign || stored.campaign,
    channel: incoming.channel || stored.channel,
  };
}
