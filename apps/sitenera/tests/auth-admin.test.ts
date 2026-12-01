import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { createServiceGateway } from "@sitenera/service/gateway.ts";
import { appMiddlewares, appScopeMiddlewares } from "@service/app/middlewares.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { CallOutcome } from "@service/common/route/http.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

const rootKey = "0123456789abcdef0123456789abcdef";
const application = defineServiceApplication({
  modules: appRouteModules,
  middleware: appMiddlewares,
  scopes: appScopeMiddlewares,
});

it("limits the static document HTTP route to authenticated changes with a configured address and explicit revision", async () => {
  const fixture = await openFixture();
  try {
    const address = "https://site.example/ja-jp";
    const commands: unknown[] = [];
    const runtime = await openServiceRuntime(application, { ...fixture.app, configuration: {
      ...fixture.app.configuration,
      staticDocumentUrls: [address],
      async manageStaticDocument(url, command) {
        assert.equal(url.href, address);
        commands.push(command);
        return null;
      },
    } });
    const gateway = createServiceGateway(runtime);
    const request = (body: Record<string, unknown>, token?: string) => gateway(new Request(
      "https://site.example/_/admin/cms-theme/static-document", {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
        body: JSON.stringify({ url: address, ...body }),
      },
    ));
    assert.equal((await request({ operation: "status" })).status, 401);
    const credentials = await signInAdmin(fixture);
    const token = credentials.cookie.slice("sitenera_admin_access=".length);
    assert.equal((await request({ operation: "status", url: address + "/other" }, token)).status, 404);
    assert.equal((await request({ operation: "rollback" }, token)).status, 400);
    const status = await request({ operation: "status" }, token);
    assert.equal(status.status, 200);
    assert.equal((await status.json()).data, null);
    assert.equal((await request({ operation: "disable", expectedRevision: null }, token)).status, 200);
    assert.deepEqual(commands, [{ operation: "status" }, { operation: "disable", expectedRevision: null }]);
  } finally {
    await fixture.close();
  }
});

describe("guest and member admin", () => {
  it("lists guests, places counts on the local day, and revokes sessions", async () => {
    const fixture = await openFixture();
    try {
      await assert.rejects(
        () => fixture.runtime.call("GET admin.guest.accounts"),
        (error: unknown) => failure(error, 401, "auth_session_required"),
      );
      const admin = await signInAdmin(fixture);
      const first = await fixture.runtime.call("POST public.guest-session.create", { body: {} });
      const second = await fixture.runtime.call("POST public.guest-session.create", { body: {} });
      const firstBody = json<{ account: { id: string }; session: { id: string } }>(first);
      const secondBody = json<{ account: { id: string } }>(second);
      await fixture.database.prepare("update guest_accounts set email = ?, name = ? where id = ?")
        .bind("needle@example.com", "Needle Guest", firstBody.account.id)
        .run();
      await fixture.database.prepare(
        "insert into guest_accounts (id, email, name, created_at, updated_at) values (?, null, ?, ?, ?), (?, null, ?, ?, ?)",
      ).bind(
        crypto.randomUUID(),
        "Early",
        "2026-01-01T18:29:00.000Z",
        "2026-01-01T18:29:00.000Z",
        crypto.randomUUID(),
        "Late",
        "2026-01-01T18:30:00.000Z",
        "2026-01-01T18:30:00.000Z",
      ).run();

      const accounts = json<{ items: { id: string; email: string | null; name: string | null }[]; total: number }>(
        await fixture.runtime.call("GET admin.guest.accounts", { headers: admin, query: { pageSize: "1" } }),
      );
      assert.equal(accounts.items.length, 1);
      assert.ok(accounts.total >= 4);
      const needle = json<{ items: { id: string; email: string | null }[]; total: number }>(
        await fixture.runtime.call("GET admin.guest.accounts", { headers: admin, query: { keyword: "needle" } }),
      );
      assert.equal(needle.total, 1);
      assert.equal(needle.items[0]?.id, firstBody.account.id);
      assert.equal(needle.items[0]?.email, "needle@example.com");
      assert.equal(JSON.stringify(needle).includes("token_hash"), false);

      const sessions = json<{ items: { id: string; state: string; accountId: string }[]; summary: { active: number } }>(
        await fixture.runtime.call("GET admin.guest.sessions", {
          headers: admin,
          query: { accountId: firstBody.account.id },
        }),
      );
      assert.equal(sessions.items.length, 1);
      assert.equal(sessions.items[0]?.id, firstBody.session.id);
      assert.equal(sessions.items[0]?.state, "active");
      assert.equal(sessions.summary.active, 1);
      const access = cookieValue(first.headers, "sitenera_guest_access");
      assert.equal(JSON.stringify(sessions).includes(access), false);

      const shanghai = await activity(fixture, admin, "2026-01-02", "2026-01-02", "Asia/Shanghai");
      assert.equal(shanghai.totals.accounts, 2);
      assert.equal(shanghai.series.reduce((sum, row) => sum + row.accounts, 0), 2);
      const kolkataEarly = await activity(fixture, admin, "2026-01-01", "2026-01-01", "Asia/Kolkata");
      assert.equal(kolkataEarly.totals.accounts, 1);
      assert.equal(kolkataEarly.series[0]?.accounts, 1);
      const kolkataLate = await activity(fixture, admin, "2026-01-02", "2026-01-02", "Asia/Kolkata");
      assert.equal(kolkataLate.totals.accounts, 1);
      const utc = await activity(fixture, admin, "2026-01-01", "2026-01-01", "UTC");
      assert.equal(utc.totals.accounts, 2);

      await assert.rejects(
        () => fixture.runtime.call("GET admin.guest.activity", {
          headers: admin,
          query: { from: "2026-01-02", to: "2026-01-01", timezone: "UTC" },
        }),
        (error: unknown) => failure(error, 400, "guest_activity"),
      );
      await assert.rejects(
        () => fixture.runtime.call("GET admin.guest.activity", {
          headers: admin,
          query: { from: "2026-01-01", to: "2026-01-01", timezone: "Not/AZone" },
        }),
        (error: unknown) => failure(error, 400, "guest_activity"),
      );

      const revoked = json<{ id: string }>(await fixture.runtime.call("POST admin.guest.revoke-session", {
        headers: admin,
        body: { id: firstBody.session.id },
      }));
      assert.equal(revoked.id, firstBody.session.id);
      const after = json<{ items: { state: string }[] }>(await fixture.runtime.call("GET admin.guest.sessions", {
        headers: admin,
        query: { accountId: firstBody.account.id },
      }));
      assert.equal(after.items[0]?.state, "revoked");
      await assert.rejects(
        () => fixture.runtime.call("GET public.guest-session.read", {
          headers: { cookie: `sitenera_guest_access=${access}` },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST admin.guest.revoke-session", {
          headers: admin,
          body: { id: crypto.randomUUID() },
        }),
        (error: unknown) => failure(error, 404, "guest_session"),
      );
      const cleared = json<{ revoked: number }>(await fixture.runtime.call("POST admin.guest.revoke-account", {
        headers: admin,
        body: { id: secondBody.account.id },
      }));
      assert.equal(cleared.revoked, 1);
      await assert.rejects(
        () => fixture.runtime.call("POST admin.guest.revoke-account", {
          headers: admin,
          body: { id: crypto.randomUUID() },
        }),
        (error: unknown) => failure(error, 404, "guest_account"),
      );
      await assertSessionActivity(fixture, admin, "guest", firstBody.session.id);
    } finally {
      await fixture.close();
    }
  });

  it("lists members, changes status without revoking, and revokes one session", async () => {
    const fixture = await openFixture();
    try {
      const admin = await signInAdmin(fixture);
      const accountId = await insertAccount(fixture, {
        account: "member",
        email: "member@example.com",
        password: "member-password",
        name: "Member",
      });
      const ticket = await sliderTicket(fixture, "member-login");
      const created = await fixture.runtime.call("POST public.member-session.create", {
        body: { identifier: "member", password: "member-password", verificationTicket: ticket },
      });
      const refresh = cookieValue(created.headers, "sitenera_member_refresh");
      const secret = await fixture.database.prepare("select password_hash from member_accounts where id = ?")
        .bind(accountId)
        .first<{ password_hash: string }>();
      const session = await fixture.database.prepare("select id, token_hash from member_sessions where account_id = ?")
        .bind(accountId)
        .first<{ id: string; token_hash: string }>();
      assert.ok(secret && session);

      const listed = json<{ items: { id: string; status: string; account: string }[]; summary: { active: number } }>(
        await fixture.runtime.call("GET admin.member.accounts", { headers: admin, query: { keyword: "member@example.com" } }),
      );
      assert.equal(listed.items.length, 1);
      assert.equal(listed.items[0]?.id, accountId);
      assert.equal(listed.items[0]?.status, "active");
      assert.equal(listed.summary.active, 1);
      const encoded = JSON.stringify(listed);
      assert.equal(encoded.includes(secret.password_hash), false);
      assert.equal(encoded.includes(session.token_hash), false);
      assert.equal(encoded.includes("password_hash"), false);

      const sessions = json<{ items: { id: string; state: string; accountLogin: string }[] }>(
        await fixture.runtime.call("GET admin.member.sessions", { headers: admin, query: { accountId } }),
      );
      assert.equal(sessions.items[0]?.id, session.id);
      assert.equal(sessions.items[0]?.state, "active");
      assert.equal(sessions.items[0]?.accountLogin, "member");

      const updated = json<{ status: string }>(await fixture.runtime.call("PATCH admin.member.status", {
        headers: admin,
        body: { id: accountId, status: "inactive" },
      }));
      assert.equal(updated.status, "inactive");
      const inactive = json<{ total: number }>(await fixture.runtime.call("GET admin.member.sessions", {
        headers: admin,
        query: { accountId, state: "active" },
      }));
      assert.equal(inactive.total, 1);
      const nextTicket = await sliderTicket(fixture, "member-login");
      await assert.rejects(
        () => fixture.runtime.call("POST public.member-session.create", {
          body: { identifier: "member", password: "member-password", verificationTicket: nextTicket },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST public.member-session.refresh", {
          headers: { cookie: `sitenera_member_refresh=${refresh}` },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );

      await fixture.runtime.call("POST admin.member.revoke-session", { headers: admin, body: { id: session.id } });
      const revoked = json<{ items: { state: string }[] }>(await fixture.runtime.call("GET admin.member.sessions", {
        headers: admin,
        query: { accountId },
      }));
      assert.equal(revoked.items[0]?.state, "revoked");
      await assert.rejects(
        () => fixture.runtime.call("PATCH admin.member.status", {
          headers: admin,
          body: { id: crypto.randomUUID(), status: "active" },
        }),
        (error: unknown) => failure(error, 404, "member_account"),
      );
      await assertSessionActivity(fixture, admin, "member", session.id);
    } finally {
      await fixture.close();
    }
  });
});

async function assertSessionActivity(
  fixture: Awaited<ReturnType<typeof openFixture>>,
  admin: Record<string, string>,
  audience: "guest" | "member",
  sessionId: string,
) {
  await fixture.database.prepare(
    `update ${audience}_sessions set created_at = ?, last_seen_at = ?, revoked_at = ? where id = ?`,
  ).bind("2026-01-01T18:29:59.999Z", "2026-01-01T18:30:00.000Z", "2026-01-02T18:30:00.000Z", sessionId).run();
  const read = async (day: string) => json<{
    totals: { sessions: number; seen: number; revoked: number };
    series: { sessions: number }[];
    sessionStates: { revoked: number };
  }>(await fixture.runtime.call(`GET admin.${audience}.activity`, {
    headers: admin, query: { from: day, to: day, timezone: "Asia/Kolkata" },
  }));
  const created = await read("2026-01-01");
  assert.deepEqual([created.totals.sessions, created.totals.seen, created.totals.revoked], [1, 0, 0]);
  assert.equal(created.series[0]?.sessions, 1);
  assert.equal(created.sessionStates.revoked, 1);
  const seen = await read("2026-01-02");
  assert.deepEqual([seen.totals.sessions, seen.totals.seen, seen.totals.revoked], [0, 1, 0]);
  const revoked = await read("2026-01-03");
  assert.deepEqual([revoked.totals.sessions, revoked.totals.seen, revoked.totals.revoked], [0, 0, 1]);
}

async function activity(
  fixture: Fixture,
  headers: { cookie: string },
  from: string,
  to: string,
  timezone: string,
) {
  return json<{ totals: { accounts: number }; series: { day: string; accounts: number }[] }>(
    await fixture.runtime.call("GET admin.guest.activity", { headers, query: { from, to, timezone } }),
  );
}

async function signInAdmin(fixture: Fixture) {
  await insertAccount(fixture, {
    account: "admin",
    password: "admin-password",
    name: "Admin",
  }, "admin");
  const ticket = await sliderTicket(fixture, "admin-login");
  const created = await fixture.runtime.call("POST public.admin-session.create", {
    body: { identifier: "admin", password: "admin-password", verificationTicket: ticket },
  });
  return { cookie: `sitenera_admin_access=${cookieValue(created.headers, "sitenera_admin_access")}` };
}

function json<T>(outcome: CallOutcome) {
  assert.equal(outcome.result.type, "json");
  if (outcome.result.type !== "json") throw new Error("Expected JSON");
  return outcome.result.data as T;
}

function failure(error: unknown, status: number, code: string) {
  return error instanceof ServiceFailure && error.status === status && error.code === code;
}

function cookieValue(headers: Headers, name: string) {
  const line = headers.getSetCookie().find((item) => item.startsWith(`${name}=`));
  assert.ok(line);
  const value = new RegExp(`${name}=([^;]+)`).exec(line)?.[1];
  assert.ok(value);
  return decodeURIComponent(value);
}

type Fixture = Awaited<ReturnType<typeof openFixture>>;

async function openFixture() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-auth-admin-"));
  const app = createServiceAppContext({
    environment: {
      NODE_ENV: "test",
      DATABASE_FILE: join(directory, "default.sqlite"),
      APP_KEY: rootKey,
      CACHE_DIR: join(directory, "cache"),
    },
    deployment: "standalone",
    mode: "test",
  });
  const database = await app.database();
  for (const statement of renderSqlSchema(applicationDatabaseSchema).split(";").map((part) => part.trim()).filter(Boolean)) {
    await database.prepare(statement).run();
  }
  return {
    app,
    database,
    runtime: await openServiceRuntime(application, app),
    async close() {
      await database.close?.();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function insertAccount(
  fixture: Fixture,
  input: { account: string; password: string; name: string; email?: string },
  audience: "member" | "admin" = "member",
) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const passwordHash = await (await fixture.app.crypto()).hashPassword(input.password);
  await fixture.database.prepare(
    `insert into ${audience}_accounts (id, account, email, name, password_hash, status, last_login_at, created_at, updated_at) values (?, ?, ?, ?, ?, 'active', null, ?, ?)`,
  ).bind(id, input.account, input.email?.trim().toLowerCase() ?? null, input.name, passwordHash, now, now).run();
  return id;
}

async function sliderTicket(fixture: Fixture, scene: string) {
  const challenge = await fixture.app.challenge();
  const issued = await challenge.issue({ method: "slider", scene, operationId: crypto.randomUUID() });
  const row = await fixture.database.prepare("select payload_ciphertext from challenge_slider where id = ?")
    .bind(issued.challengeId)
    .first<{ payload_ciphertext: string }>();
  const payload = JSON.parse(await (await fixture.app.crypto()).decrypt(row!.payload_ciphertext, "challenge.slider")) as {
    slider: { solutionX: number };
  };
  const verified = await challenge.verify(issued.challengeId, { method: "slider", responseX: payload.slider.solutionX });
  return verified.ticket;
}
