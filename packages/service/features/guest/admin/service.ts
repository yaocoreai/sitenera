import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { AppContext } from "../../../common/app/context.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { clearAccess } from "../../../common/auth/issue.ts";
import { authNow } from "../../../common/auth/time.ts";
import {
  analyticsMaxRangeDays,
  isTimeZone,
  localDay,
  localDaySpan,
  localDayUtcRange,
  nextLocalDay,
} from "../../analytics/service.ts";
import { guestRealm } from "../realm.ts";
import { guestAccountTable, guestSessionTable } from "../tables.ts";
import { GuestAdminError } from "./errors.ts";

const accounts = guestAccountTable.name;
const sessions = guestSessionTable.name;

export type GuestSessionState = "active" | "revoked" | "expired";

export type GuestAccountRow = Readonly<{
  id: string;
  email: string | null;
  name: string | null;
  createdAt: string;
  updatedAt: string;
}>;

export type GuestSessionRow = Readonly<{
  id: string;
  accountId: string;
  accountEmail: string | null;
  accountName: string | null;
  deviceName: string | null;
  clientType: string;
  ipAddress: string | null;
  userAgent: string | null;
  lastSeenAt: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  state: GuestSessionState;
}>;

export type GuestSessionSummary = Readonly<{ active: number; revoked: number; expired: number }>;

export type GuestActivityRank = Readonly<{ key: string; label: string; count: number }>;

export type GuestActivityReport = Readonly<{
  from: string;
  to: string;
  timezone: string;
  totals: Readonly<{ accounts: number; sessions: number; seen: number; revoked: number }>;
  series: readonly Readonly<{ day: string; accounts: number; sessions: number }>[];
  clients: readonly GuestActivityRank[];
  sessionStates: GuestSessionSummary;
}>;

export async function readGuestActivity(
  database: Database,
  input: Readonly<{ from: string; to: string; timezone: string }>,
): Promise<GuestActivityReport> {
  const range = activityRange(input);
  const now = authNow();
  const [accountMinutes, sessionMinutes, accountTotal, sessionTotal, seen, revoked, states, clients] = await Promise.all([
    minuteCounts(database, accounts, "created_at", range.start, range.end),
    minuteCounts(database, sessions, "created_at", range.start, range.end),
    countBetween(database, accounts, "created_at", range.start, range.end),
    countBetween(database, sessions, "created_at", range.start, range.end),
    countBetween(database, sessions, "last_seen_at", range.start, range.end),
    countBetween(database, sessions, "revoked_at", range.start, range.end),
    sessionStates(database, sessions, range.start, range.end, now),
    clientRanks(database, sessions, range.start, range.end),
  ]);
  const accountDays = foldDays(accountMinutes, input.timezone, input.from, input.to);
  const sessionDays = foldDays(sessionMinutes, input.timezone, input.from, input.to);
  return {
    from: input.from,
    to: input.to,
    timezone: input.timezone,
    totals: { accounts: accountTotal, sessions: sessionTotal, seen, revoked },
    series: accountDays.map((row, index) => ({
      day: row.day,
      accounts: row.count,
      sessions: sessionDays[index]?.count ?? 0,
    })),
    clients: withOther(clients, sessionTotal),
    sessionStates: states,
  };
}

export async function listGuestAccounts(
  database: Database,
  input: Readonly<{ offset: number; limit: number; keyword?: string }>,
) {
  const values: unknown[] = [];
  const where = accountWhere(input.keyword, values);
  const db = orm(database);
  const [rows, count] = await Promise.all([
    db
      .table(fromExpression(`${accounts} ${where}`))
      .selectRaw("id, email, name, created_at, updated_at")
      .orderByRaw("created_at desc, id desc")
      .limitRaw("?")
      .offsetRaw("?")
      .statement(...values, input.limit, input.offset)
      .all<AccountRecord>(),
    db
      .table(fromExpression(`${accounts} ${where}`))
      .selectRaw("count(*) as count")
      .statement(...values)
      .first<CountRow>(),
  ]);
  return {
    items: (rows.results ?? []).map(accountView),
    total: Number(count?.count ?? 0),
  };
}

export async function listGuestSessions(
  database: Database,
  input: Readonly<{ offset: number; limit: number; keyword?: string; state?: GuestSessionState; accountId?: string }>,
) {
  const now = authNow();
  const scopeValues: unknown[] = [];
  const scope = sessionScope(input.keyword, input.accountId, scopeValues);
  const values = [...scopeValues];
  const predicates = [...scope];
  appendState(predicates, values, input.state, now);
  const where = predicates.length ? `where ${predicates.join(" and ")}` : "";
  const scopeWhere = scope.length ? `where ${scope.join(" and ")}` : "";
  const db = orm(database);
  const [rows, count, summary] = await Promise.all([
    db
      .table(fromExpression(`${sessions} session`))
      .selectRaw(
        "session.id, session.account_id, account.email as account_email, account.name as account_name,\n              session.device_name, session.client_type, session.ip_address, session.user_agent,\n              session.last_seen_at, session.expires_at, session.revoked_at, session.created_at",
      )
      .joinRaw(
        `join ${accounts} account on account.id = session.account_id
               ${where}`,
      )
      .orderByRaw("session.created_at desc, session.id desc")
      .limitRaw("?")
      .offsetRaw("?")
      .statement(...values, input.limit, input.offset)
      .all<SessionRecord>(),
    db
      .table(fromExpression(`${sessions} session`))
      .selectRaw("count(*) as count")
      .joinRaw(`join ${accounts} account on account.id = session.account_id ${where}`)
      .statement(...values)
      .first<CountRow>(),
    sessionSummary(database, scopeWhere, scopeValues, now),
  ]);
  return {
    items: (rows.results ?? []).map((row) => sessionView(row, now)),
    total: Number(count?.count ?? 0),
    summary,
  };
}

export async function revokeGuestSession(app: AppContext, id: string) {
  const database = await app.database();
  const db = orm(database);
  const row = await db
    .table(fromExpression(sessions))
    .selectRaw("id")
    .whereRaw("id = ?")
    .statement(id)
    .first<{ id: string }>();
  if (!row) throw new GuestAdminError(404, "guest_session", "Session was not found");
  const now = authNow();
  await db
    .table(fromExpression(sessions))
    .updateRaw("revoked_at = ?, updated_at = ?")
    .whereRaw("id = ? and revoked_at is null")
    .statement(now, now, id)
    .run();
  await clearAccess(await app.auth(), guestRealm, database, id);
  return { id };
}

export async function revokeGuestAccountSessions(app: AppContext, id: string) {
  const database = await app.database();
  const db = orm(database);
  const account = await db
    .table(fromExpression(accounts))
    .selectRaw("id")
    .whereRaw("id = ?")
    .statement(id)
    .first<{ id: string }>();
  if (!account) throw new GuestAdminError(404, "guest_account", "Account was not found");
  const open = await db
    .table(fromExpression(sessions))
    .selectRaw("id")
    .whereRaw("account_id = ? and revoked_at is null")
    .statement(id)
    .all<{ id: string }>();
  const now = authNow();
  const written = await db
    .table(fromExpression(sessions))
    .updateRaw("revoked_at = ?, updated_at = ?")
    .whereRaw("account_id = ? and revoked_at is null")
    .statement(now, now, id)
    .run();
  const auth = await app.auth();
  for (const row of open.results ?? []) await clearAccess(auth, guestRealm, database, row.id);
  return { id, revoked: written.rowsWritten ?? 0 };
}

function activityRange(input: Readonly<{ from: string; to: string; timezone: string }>) {
  if (!isTimeZone(input.timezone)) throw new GuestAdminError(400, "guest_activity", "Invalid time zone");
  if (input.from > input.to || localDaySpan(input.from, input.to) === 0) {
    throw new GuestAdminError(400, "guest_activity", "Invalid date range");
  }
  if (localDaySpan(input.from, input.to) > analyticsMaxRangeDays) {
    throw new GuestAdminError(400, "guest_activity", "Date range is too long");
  }
  return {
    start: localDayUtcRange(input.from, input.timezone).start.toISOString(),
    end: localDayUtcRange(input.to, input.timezone).end.toISOString(),
  };
}

function accountWhere(keyword: string | undefined, values: unknown[]) {
  if (!keyword) return "";
  const needle = keyword.toLowerCase();
  values.push(needle, needle, needle);
  return "where instr(lower(id), ?) > 0 or instr(lower(coalesce(email, '')), ?) > 0 or instr(lower(coalesce(name, '')), ?) > 0";
}

function sessionScope(keyword: string | undefined, accountId: string | undefined, values: unknown[]) {
  const predicates: string[] = [];
  if (accountId) {
    predicates.push("session.account_id = ?");
    values.push(accountId);
  }
  if (keyword) {
    const needle = keyword.toLowerCase();
    predicates.push(`(
      instr(lower(session.id), ?) > 0
      or instr(lower(session.account_id), ?) > 0
      or instr(lower(coalesce(account.email, '')), ?) > 0
      or instr(lower(coalesce(account.name, '')), ?) > 0
      or instr(lower(coalesce(session.device_name, '')), ?) > 0
      or instr(lower(session.client_type), ?) > 0
      or instr(lower(coalesce(session.ip_address, '')), ?) > 0
      or instr(lower(coalesce(session.user_agent, '')), ?) > 0
    )`);
    values.push(needle, needle, needle, needle, needle, needle, needle, needle);
  }
  return predicates;
}

function appendState(predicates: string[], values: unknown[], state: GuestSessionState | undefined, now: string) {
  if (state === "active") {
    predicates.push("session.revoked_at is null and session.expires_at > ?");
    values.push(now);
  } else if (state === "revoked") {
    predicates.push("session.revoked_at is not null");
  } else if (state === "expired") {
    predicates.push("session.revoked_at is null and session.expires_at <= ?");
    values.push(now);
  }
}

async function sessionSummary(database: Database, where: string, values: readonly unknown[], now: string) {
  const db = orm(database);
  const row = await db
    .table(fromExpression(`${sessions} session`))
    .selectRaw(
      "sum(case when session.revoked_at is not null then 1 else 0 end) as revoked,\n       sum(case when session.revoked_at is null and session.expires_at > ? then 1 else 0 end) as active,\n       sum(case when session.revoked_at is null and session.expires_at <= ? then 1 else 0 end) as expired",
    )
    .joinRaw(
      `join ${accounts} account on account.id = session.account_id
         ${where}`,
    )
    .statement(now, now, ...values)
    .first<StateRow>();
  return {
    active: Number(row?.active ?? 0),
    revoked: Number(row?.revoked ?? 0),
    expired: Number(row?.expired ?? 0),
  };
}

function accountView(row: AccountRecord): GuestAccountRow {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sessionView(row: SessionRecord, now: string): GuestSessionRow {
  return {
    id: row.id,
    accountId: row.account_id,
    accountEmail: row.account_email,
    accountName: row.account_name,
    deviceName: row.device_name,
    clientType: row.client_type,
    ipAddress: row.ip_address,
    userAgent: row.user_agent,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    state: row.revoked_at ? "revoked" : row.expires_at <= now ? "expired" : "active",
  };
}

type CountTable = typeof accounts | typeof sessions;
type CountColumn = "created_at" | "last_seen_at" | "revoked_at";

async function countBetween(database: Database, table: CountTable, column: CountColumn, start: string, end: string) {
  const db = orm(database);
  const row = await db
    .table(fromExpression(table))
    .selectRaw("count(*) as count")
    .whereRaw(`${column} >= ? and ${column} < ?`)
    .statement(start, end)
    .first<CountRow>();
  return Number(row?.count ?? 0);
}

async function minuteCounts(database: Database, table: CountTable, column: "created_at", start: string, end: string) {
  const db = orm(database);
  const listed = await db
    .table(fromExpression(table))
    .selectRaw(`substr(${column}, 1, 16) as minute, count(*) as count`)
    .whereRaw(`${column} >= ? and ${column} < ?`)
    .groupByRaw("minute")
    .statement(start, end)
    .all<{ minute: string; count: number }>();
  return listed.results ?? [];
}

async function sessionStates(database: Database, table: typeof sessions, start: string, end: string, now: string) {
  const db = orm(database);
  const row = await db
    .table(fromExpression(table))
    .selectRaw(
      "sum(case when revoked_at is not null then 1 else 0 end) as revoked,\n       sum(case when revoked_at is null and expires_at > ? then 1 else 0 end) as active,\n       sum(case when revoked_at is null and expires_at <= ? then 1 else 0 end) as expired",
    )
    .whereRaw("created_at >= ? and created_at < ?")
    .statement(now, now, start, end)
    .first<StateRow>();
  return {
    active: Number(row?.active ?? 0),
    revoked: Number(row?.revoked ?? 0),
    expired: Number(row?.expired ?? 0),
  };
}

async function clientRanks(database: Database, table: typeof sessions, start: string, end: string) {
  const db = orm(database);
  const listed = await db
    .table(fromExpression(table))
    .selectRaw("client_type as key, count(*) as count")
    .whereRaw("created_at >= ? and created_at < ?")
    .groupByRaw("client_type")
    .orderByRaw("count desc, client_type asc")
    .limitRaw("8")
    .statement(start, end)
    .all<{ key: string; count: number }>();
  return (listed.results ?? []).map((row) => ({
    key: row.key,
    label: row.key,
    count: Number(row.count),
  }));
}

function withOther(rows: readonly GuestActivityRank[], total: number) {
  const listed = rows.reduce((sum, row) => sum + row.count, 0);
  const other = total - listed;
  if (other <= 0) return rows;
  return [...rows, { key: "__other__", label: "Other", count: other }];
}

function foldDays(
  rows: readonly Readonly<{ minute: string; count: number }>[],
  timeZone: string,
  from: string,
  to: string,
) {
  const days = new Map<string, number>();
  for (let day = from, guard = 0; day <= to && guard < analyticsMaxRangeDays; guard += 1) {
    days.set(day, 0);
    const next = nextLocalDay(day);
    if (next <= day) break;
    day = next;
  }
  for (const row of rows) {
    const instant = new Date(`${row.minute}:00.000Z`);
    if (Number.isNaN(instant.getTime())) continue;
    const day = localDay(instant, timeZone);
    if (!days.has(day)) continue;
    days.set(day, (days.get(day) ?? 0) + Number(row.count));
  }
  return [...days.entries()].map(([day, count]) => ({ day, count }));
}

type CountRow = { count: number };
type StateRow = { active: number | null; revoked: number | null; expired: number | null };
type AccountRecord = { id: string; email: string | null; name: string | null; created_at: string; updated_at: string };
type SessionRecord = {
  id: string;
  account_id: string;
  account_email: string | null;
  account_name: string | null;
  device_name: string | null;
  client_type: string;
  ip_address: string | null;
  user_agent: string | null;
  last_seen_at: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
};
