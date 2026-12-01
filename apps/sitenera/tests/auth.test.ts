import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { createServiceGateway } from "@sitenera/service/gateway.ts";
import { appMiddlewares, appScopeMiddlewares } from "@service/app/middlewares.ts";
import { readInstallStatus } from "@service/features/install/service.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { createAppContext, type AppContext } from "@service/common/app/context.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import { AuthRejected } from "@service/common/auth/errors.ts";
import type { EmailMessage } from "@service/common/email/contracts.ts";
import { authPasswordResetMaxAgeSeconds, authPasswordResetPurpose, type AuthPrincipal } from "@service/common/auth/policy.ts";
import { createPasswordResetToken } from "@service/common/auth/token.ts";
import {
  changeMemberEmail,
  changeMemberPassword,
  requestMemberPasswordReset,
  resetMemberPassword,
} from "@service/features/member/profile/service.ts";
import { challengeProviders } from "@service/common/challenge/providers.ts";
import { createChallengeService } from "@service/common/challenge/service.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { createAgentDocumentHandler } from "../../admin/src/features/admin/agent/route.ts";

const rootKey = "0123456789abcdef0123456789abcdef";
const application = defineServiceApplication({
  modules: appRouteModules,
  middleware: appMiddlewares,
  scopes: appScopeMiddlewares,
});

describe("auth", () => {
  it("defaults the app name and prefixes session cookies", async () => {
    const unnamed = createAppContext({
      platform: { deployment: "standalone", mode: "test" },
      configuration: { allowedOrigins: [] },
    });
    assert.equal(unnamed.platform.appName, "sitenera");
    const named = await openAuth({ APP_NAME: "acme" });
    try {
      const created = await named.runtime.call("POST public.guest-session.create", { body: {} });
      assert.equal(created.result.type, "json");
      const access = cookieValue(created.headers, "acme_guest_access");
      const refresh = cookieValue(created.headers, "acme_guest_refresh");
      assert.match(access, /^at-/);
      assert.match(refresh, /^rt-/);
      const accessLine = cookieLine(created.headers, "acme_guest_access");
      const refreshLine = cookieLine(created.headers, "acme_guest_refresh");
      assert.equal(accessLine.includes("HttpOnly"), true);
      assert.equal(accessLine.includes("SameSite=Lax"), true);
      assert.equal(accessLine.includes("Max-Age=900"), true);
      assert.equal(accessLine.includes("Secure"), false);
      assert.equal(refreshLine.includes("Max-Age=2592000"), true);
      if (created.result.type !== "json") return;
      const body = JSON.stringify(created.result.data);
      assert.equal(body.includes(access), false);
      assert.equal(body.includes(refresh), false);
    } finally {
      await named.close();
    }
  });

  it("creates independent guest sessions and accepts a bearer token", async () => {
    const fixture = await openAuth();
    try {
      const first = await fixture.runtime.call("POST public.guest-session.create", { body: {} });
      const second = await fixture.runtime.call("POST public.guest-session.create", { body: {} });
      const firstToken = cookieValue(first.headers, "sitenera_guest_access");
      const secondToken = cookieValue(second.headers, "sitenera_guest_access");
      const firstRead = await fixture.runtime.call("GET public.guest-session.read", {
        headers: { cookie: `sitenera_guest_access=${firstToken}` },
      });
      const bearerRead = await fixture.runtime.call("GET public.guest-session.read", {
        headers: { authorization: `Bearer ${secondToken}` },
      });
      assert.equal(firstRead.result.type, "json");
      assert.equal(bearerRead.result.type, "json");
      if (firstRead.result.type !== "json" || bearerRead.result.type !== "json") return;
      const firstBody = firstRead.result.data as { account: { id: string } };
      const secondBody = bearerRead.result.data as { account: { id: string } };
      assert.notEqual(firstBody.account.id, secondBody.account.id);
      await assert.rejects(
        () => fixture.runtime.call("GET public.guest-session.read"),
        (error: unknown) => failure(error, 401, "auth_session_required"),
      );
      await assert.rejects(
        () => fixture.runtime.call("GET public.admin-session.read", {
          headers: { authorization: `Bearer ${firstToken}` },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
    } finally {
      await fixture.close();
    }
  });

  it("keeps browser identity reads separate from route authentication", async () => {
    const fixture = await openAuth();
    try {
      const anonymous = await createServiceGateway(fixture.runtime)(new Request("https://site.test/_/public/identity/read"));
      assert.equal(anonymous.status, 200);
      assert.equal(anonymous.headers.get("cache-control"), "private, no-store");
      assert.equal(anonymous.headers.getSetCookie().length, 0);
      assert.deepEqual((await anonymous.json()).data, { kind: "anonymous", sessions: { member: false, guest: false } });
      const created = await fixture.runtime.call("POST public.guest-session.create", { body: {} });
      const refresh = cookieValue(created.headers, "sitenera_guest_refresh");
      const guest = await fixture.runtime.call("GET public.identity.read", {
        headers: { cookie: `sitenera_guest_refresh=${refresh}` },
      });
      assert.equal(guest.headers.getSetCookie().length, 0);
      assert.equal(guest.result.type, "json");
      if (guest.result.type !== "json") return;
      assert.deepEqual(guest.result.data, { kind: "guest", sessions: { member: false, guest: true } });

      await insertAccount(fixture, "member", {
        account: "member",
        password: "member-password",
        name: "Member",
      });
      const member = await fixture.runtime.call("POST public.member-session.create", {
        body: {
          identifier: "member",
          password: "member-password",
          verificationTicket: await sliderTicket(fixture, "member-login"),
        },
      });
      const memberRefresh = cookieValue(member.headers, "sitenera_member_refresh");
      const browserHeaders = { cookie: `sitenera_member_access=invalid; sitenera_member_refresh=${memberRefresh}` };
      const both = await fixture.runtime.call("GET public.identity.read", {
        headers: { cookie: `${browserHeaders.cookie}; sitenera_guest_refresh=${refresh}` },
      });
      assert.equal(both.headers.getSetCookie().length, 0);
      assert.equal(both.result.type, "json");
      if (both.result.type !== "json") return;
      assert.deepEqual(both.result.data, { kind: "member", sessions: { member: true, guest: true } });

      const withBearer = { ...browserHeaders, authorization: "Bearer invalid" };
      const identity = await fixture.runtime.call("GET public.identity.read", { headers: withBearer });
      assert.equal(identity.headers.getSetCookie().length, 0);
      assert.equal(identity.result.type, "json");
      if (identity.result.type !== "json") return;
      assert.deepEqual(identity.result.data, { kind: "member", sessions: { member: true, guest: false } });
      await assert.rejects(
        () => fixture.runtime.call("GET member.member-session.read", { headers: withBearer }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );

      const renewed = await fixture.runtime.call("GET member.member-session.read", { headers: browserHeaders });
      assert.match(cookieValue(renewed.headers, "sitenera_member_access"), /^at-/);
      assert.equal(renewed.headers.getSetCookie().length, 1);
    } finally {
      await fixture.close();
    }
  });

  it("logs a member in only after the password and ticket succeed", async () => {
    const fixture = await openAuth();
    try {
      await insertAccount(fixture, "member", {
        account: "member",
        email: "Member@Example.com",
        password: "member-password",
        name: "Member",
      });
      const ticket = await sliderTicket(fixture, "member-login");
      await assert.rejects(
        () => fixture.runtime.call("POST public.member-session.create", {
          body: { identifier: "member", password: "wrong-password", verificationTicket: ticket },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      const pending = await fixture.database
        .prepare("select count(*) as count from challenge_ticket where status = 'pending'")
        .first<{ count: number }>();
      assert.equal(Number(pending?.count), 1);
      const created = await fixture.runtime.call("POST public.member-session.create", {
        body: {
          identifier: " member@example.com ",
          password: "member-password",
          verificationTicket: ticket,
          deviceId: "device-a",
        },
      });
      assert.equal(created.result.type, "json");
      if (created.result.type !== "json") return;
      const body = created.result.data as {
        user: { account: string; name: string };
        session: { account: string };
      };
      assert.equal(body.user.account, "member");
      assert.equal(body.user.name, "Member");
      assert.equal(body.session.account, "member");
      assert.equal(JSON.stringify(body).includes(cookieValue(created.headers, "sitenera_member_access")), false);
      assert.equal(JSON.stringify(body).includes(cookieValue(created.headers, "sitenera_member_refresh")), false);
      await assert.rejects(
        () => fixture.runtime.call("POST public.member-session.create", {
          body: {
            identifier: "member",
            password: "member-password",
            verificationTicket: ticket,
            deviceId: "device-a",
          },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      await fixture.runtime.call("POST public.challenge.issue", {
        headers: { "user-agent": "sitenera-test" },
        body: { scene: "member-login", method: "slider", operationId: crypto.randomUUID() },
      });
    } finally {
      await fixture.close();
    }
  });

  it("keeps the current device session and links contacts without merging identities", async () => {
    const fixture = await openAuth();
    try {
      const userId = await insertAccount(fixture, "member", {
        account: "member",
        password: "member-password",
        name: "Member",
      });
      await insertAccount(fixture, "admin", {
        account: "admin",
        email: "clash@example.com",
        password: "admin-password",
        name: "Admin",
      });
      const guestId = crypto.randomUUID();
      const clashGuestId = crypto.randomUUID();
      const now = new Date().toISOString();
      await fixture.database
        .prepare("insert into guest_accounts (id, email, name, created_at, updated_at) values (?, ?, null, ?, ?)")
        .bind(guestId, "shared@example.com", now, now)
        .run();
      await fixture.database
        .prepare("insert into guest_accounts (id, email, name, created_at, updated_at) values (?, ?, null, ?, ?)")
        .bind(clashGuestId, "clash@example.com", now, now)
        .run();
      await fixture.database
        .prepare("insert into member_identities (id, identity_id, guest_account_id, member_account_id, admin_account_id, \"match\", created_at) values (?, ?, ?, null, null, 'email', ?)")
        .bind(crypto.randomUUID(), "identity-email", guestId, now)
        .run();
      await fixture.database
        .prepare("insert into member_identities (id, identity_id, guest_account_id, member_account_id, admin_account_id, \"match\", created_at) values (?, ?, ?, null, null, 'email', ?)")
        .bind(crypto.randomUUID(), "identity-guest", clashGuestId, now)
        .run();
      await fixture.database
        .prepare("insert into member_identities (id, identity_id, guest_account_id, member_account_id, admin_account_id, \"match\", created_at) values (?, ?, null, null, ?, 'email', ?)")
        .bind(
          crypto.randomUUID(),
          "identity-admin",
          (await fixture.database.prepare("select id from admin_accounts where account = 'admin'").first<{ id: string }>())?.id,
          now,
        )
        .run();
      const ticket = await sliderTicket(fixture, "member-login");
      const created = await fixture.runtime.call("POST public.member-session.create", {
        body: {
          identifier: "member",
          password: "member-password",
          verificationTicket: ticket,
          deviceId: "device-a",
        },
      });
      const firstToken = cookieValue(created.headers, "sitenera_member_access");
      const replacedTicket = await sliderTicket(fixture, "member-login");
      const replaced = await fixture.runtime.call("POST public.member-session.create", {
        body: {
          identifier: "member",
          password: "member-password",
          verificationTicket: replacedTicket,
          deviceId: "device-a",
        },
      });
      const current = cookieValue(replaced.headers, "sitenera_member_access");
      const replacedRefresh = cookieValue(replaced.headers, "sitenera_member_refresh");
      await assert.rejects(
        () => fixture.runtime.call("GET member.member-session.read", {
          headers: { authorization: `Bearer ${firstToken}` },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      const otherTicket = await sliderTicket(fixture, "member-login");
      const other = await fixture.runtime.call("POST public.member-session.create", {
        body: {
          identifier: "member",
          password: "member-password",
          verificationTicket: otherTicket,
          deviceId: "device-b",
        },
      });
      const otherToken = cookieValue(other.headers, "sitenera_member_access");
      const listed = await fixture.runtime.call("GET member.member-session.list", {
        headers: { cookie: `sitenera_member_access=${otherToken}` },
      });
      assert.equal(listed.result.type, "json");
      if (listed.result.type !== "json") return;
      const sessions = (listed.result.data as { sessions: { current: boolean; deviceId: string }[] }).sessions;
      assert.deepEqual(sessions.map((session) => session.deviceId).sort(), ["device-a", "device-b"]);
      assert.equal(sessions.find((session) => session.deviceId === "device-b")?.current, true);
      assert.equal(sessions.find((session) => session.deviceId === "device-a")?.current, false);
      const clashTicket = await emailTicket(fixture, "member-email", "clash@example.com");
      await assert.rejects(
        () => fixture.runtime.call("POST member.member-profile.email", {
          headers: { cookie: `sitenera_member_access=${otherToken}` },
          body: {
            email: "clash@example.com",
            verificationTicket: clashTicket,
          },
        }),
        (error: unknown) => failure(error, 409, "auth_contact_conflict"),
      );
      await insertAccount(fixture, "member", {
        account: "taken",
        email: "taken@example.com",
        password: "taken-password",
        name: "Taken",
      });
      const takenTicket = await emailTicket(fixture, "member-email", "taken@example.com");
      await assert.rejects(
        () => fixture.runtime.call("POST member.member-profile.email", {
          headers: { cookie: `sitenera_member_access=${otherToken}` },
          body: { email: "taken@example.com", verificationTicket: takenTicket },
        }),
        (error: unknown) => failure(error, 409, "auth_contact_conflict"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST member.member-profile.email", {
          headers: { cookie: `sitenera_member_access=${otherToken}` },
          body: { email: "taken@example.com", verificationTicket: takenTicket },
        }),
        (error: unknown) => failure(error, 409, "auth_contact_conflict"),
      );
      const emailTicketValue = await emailTicket(fixture, "member-email", "Shared@Example.com");
      const updated = await fixture.runtime.call("POST member.member-profile.email", {
        headers: { cookie: `sitenera_member_access=${otherToken}` },
        body: {
          email: "Shared@Example.com",
          verificationTicket: emailTicketValue,
        },
      });
      assert.equal(updated.result.type, "json");
      const linked = await fixture.database
        .prepare("select identity_id from member_identities where member_account_id = ?")
        .bind(userId)
        .first<{ identity_id: string }>();
      const guestLink = await fixture.database
        .prepare("select identity_id from member_identities where guest_account_id = ?")
        .bind(guestId)
        .first<{ identity_id: string }>();
      assert.equal(linked?.identity_id, "identity-email");
      assert.equal(guestLink?.identity_id, "identity-email");
      await fixture.runtime.call("POST member.member-profile.password", {
        headers: { cookie: `sitenera_member_access=${otherToken}` },
        body: { password: "next-password" },
      });
      await assert.rejects(
        () => fixture.runtime.call("GET member.member-session.read", {
          headers: { authorization: `Bearer ${current}` },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST public.member-session.refresh", {
          body: { refreshToken: replacedRefresh },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      const kept = await fixture.runtime.call("GET member.member-profile.read", {
        headers: { cookie: `sitenera_member_access=${otherToken}` },
      });
      assert.equal(kept.result.type, "json");
      if (kept.result.type !== "json") return;
      assert.equal((kept.result.data as { email?: string }).email, "shared@example.com");
      await assert.rejects(
        () => fixture.runtime.call("POST member.member-session.revoke", {
          headers: { cookie: `sitenera_member_access=${otherToken}` },
          body: { sessionId: crypto.randomUUID() },
        }),
        (error: unknown) => failure(error, 404, "auth_session_not_found"),
      );
    } finally {
      await fixture.close();
    }
  });

  it("rejects a disabled admin and an unknown account the same way", async () => {
    const fixture = await openAuth();
    try {
      await insertAccount(fixture, "admin", {
        account: "admin",
        password: "admin-password",
        name: "Admin",
        status: "inactive",
      });
      const ticket = await sliderTicket(fixture, "admin-login");
      await assert.rejects(
        () => fixture.runtime.call("POST public.admin-session.create", {
          body: { identifier: "admin", password: "admin-password", verificationTicket: ticket },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      await fixture.database.prepare("update admin_accounts set status = 'active'").run();
      const created = await fixture.runtime.call("POST public.admin-session.create", {
        body: { identifier: "admin", password: "admin-password", verificationTicket: ticket },
      });
      assert.equal(created.result.type, "json");
      const missing = await sliderTicket(fixture, "admin-login");
      await assert.rejects(
        () => fixture.runtime.call("POST public.admin-session.create", {
          body: { identifier: "missing", password: "admin-password", verificationTicket: missing },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      const token = cookieValue(created.headers, "sitenera_admin_access");
      const listed = await fixture.runtime.call("GET admin.admin-session.list", {
        headers: { cookie: `sitenera_admin_access=${token}` },
      });
      assert.equal(listed.result.type, "json");
      if (listed.result.type !== "json") return;
      const sessions = (listed.result.data as {
        sessions: { id: string; adminId: string; current: boolean; createdAt: string }[];
      }).sessions;
      assert.equal(sessions.length, 1);
      assert.equal(sessions[0]?.current, true);
      assert.equal(typeof sessions[0]?.adminId, "string");
      const stored = await fixture.database
        .prepare("select created_at from admin_sessions where id = ?")
        .bind(sessions[0]?.id)
        .first<{ created_at: string }>();
      assert.equal(sessions[0]?.createdAt, stored?.created_at);
    } finally {
      await fixture.close();
    }
  });

  it("creates the first administrator and then rejects another install", async () => {
    const fixture = await openAuth();
    try {
      const before = await fixture.runtime.call("GET public.install.status");
      assert.equal(before.result.type, "json");
      if (before.result.type !== "json") return;
      assert.deepEqual(before.result.data, { installed: false, skipLogin: false, ops: false });
      await assert.rejects(
        () => fixture.runtime.call("POST public.install.setup", {
          body: { account: "owner", name: "Owner", password: "password" },
        }),
        (error: unknown) => failure(error, 400, "invalid_input"),
      );
      const created = await fixture.runtime.call("POST public.install.setup", {
        body: installBody({
          account: " owner ",
          name: " Owner ",
          email: "   ",
          siteName: " Primary ",
          defaultLocale: "EN-US",
          defaultCurrency: "USD",
          siteHost: "Example.COM.",
        }),
      });
      assert.equal(created.result.type, "json");
      assert.equal(created.headers.getSetCookie().some((line) => line.startsWith("sitenera_admin_")), false);
      if (created.result.type !== "json") return;
      const installed = created.result.data as {
        id: string;
        account: string;
        name: string;
        email: string | null;
        installed: true;
      };
      assert.equal(installed.account, "owner");
      assert.equal(installed.name, "Owner");
      assert.equal(installed.email, null);
      assert.equal(installed.installed, true);
      assert.equal(JSON.stringify(installed).includes("owner-password1"), false);
      const link = await fixture.database
        .prepare("select id from member_identities where admin_account_id = ?")
        .bind(installed.id)
        .first<{ id: string }>();
      assert.equal(link, null);
      const flow = JSON.parse(await (await fixture.app.cache()).get("install") ?? "null") as {
        installed?: boolean;
        accountId?: string;
        completedAt?: string;
      };
      assert.equal(flow.installed, true);
      assert.equal(flow.accountId, installed.id);
      assert.equal(typeof flow.completedAt, "string");
      assert.equal(JSON.stringify(flow).includes("owner-password1"), false);
      const site = await configJson<{
        remark: string | null;
        defaultLocale: string;
        supportedLocales: string[];
        defaultCurrency: string;
        publishedThemeId: string | null;
      }>(fixture.database, "cms.site");
      assert.equal(site?.remark, "Primary");
      assert.equal(site?.defaultLocale, "en-us");
      assert.deepEqual(site?.supportedLocales, ["en-us"]);
      const translationGroup = await fixture.database
        .prepare("select source_locale from translation_groups where group_key = 'site'")
        .first<{ source_locale: string }>();
      assert.equal(translationGroup?.source_locale, "en-us");
      assert.equal(site?.defaultCurrency, "usd");
      const domains = await configJson<{ items: { host: string; canonicalPolicy: string }[] }>(fixture.database, "cms.site.domains");
      assert.equal(domains?.items[0]?.host, "example.com");
      assert.equal(domains?.items[0]?.canonicalPolicy, "independent");
      const theme = await fixture.database
        .prepare("select id, name, content_json from cms_themes")
        .first<{ id: string; name: string; content_json: string }>();
      assert.equal(theme?.name, "Primary");
      assert.deepEqual(JSON.parse(theme?.content_json ?? "null"), { slots: {} });
      assert.equal(site?.publishedThemeId, theme?.id);
      const counts = await fixture.database
        .prepare(
          `select
            (select count(*) from admin_accounts) as admins,
            (select count(*) from config_records where key = 'cms.site' and deleted_at is null) as sites,
            (select count(*) from config_records where key = 'cms.site.domains' and deleted_at is null) as domains,
            (select count(*) from config_records where key = 'cms.site.consent' and deleted_at is null) as consents,
            (select count(*) from cms_modules) as modules,
            (select count(*) from sqlite_master where type='table' and name glob 'cms_meta_*') as metas,
            (select count(*) from cms_asset_sources) as assets`,
        )
        .first<{
          admins: number;
          sites: number;
          domains: number;
          consents: number;
          modules: number;
          metas: number;
          assets: number;
        }>();
      assert.equal(Number(counts?.admins), 1);
      assert.equal(Number(counts?.sites), 1);
      assert.equal(Number(counts?.domains), 1);
      assert.equal(Number(counts?.consents), 1);
      assert.equal(Number(counts?.modules), 0);
      assert.equal(Number(counts?.metas), 0);
      assert.equal(Number(counts?.assets), 0);
      const after = await fixture.runtime.call("GET public.install.status");
      assert.equal(after.result.type, "json");
      if (after.result.type !== "json") return;
      assert.deepEqual(after.result.data, { installed: true, skipLogin: false, ops: false });
      assert.equal(after.headers.getSetCookie().some((line) => line.startsWith("sitenera_admin_")), false);
      await assert.rejects(
        () => fixture.runtime.call("POST public.install.setup", {
          body: installBody({ account: "other", name: "Other", password: "other-password1" }),
        }),
        (error: unknown) => failure(error, 409, "install_already_configured"),
      );
      const ticket = await sliderTicket(fixture, "admin-login");
      const session = await fixture.runtime.call("POST public.admin-session.create", {
        body: { identifier: "owner", password: "owner-password1", verificationTicket: ticket },
      });
      assert.equal(session.result.type, "json");
    } finally {
      await fixture.close();
    }
  });

  it("installs a site without consulting public enum catalogs", async () => {
    const fixture = await openAuth({}, { seedEnums: false });
    try {
      const created = await fixture.runtime.call("POST public.install.setup", {
        body: installBody({ defaultLocale: "fr", defaultCurrency: "eur" }),
      });
      assert.equal(created.result.type, "json");
      const site = await configJson<{ defaultLocale: string; defaultCurrency: string }>(fixture.database, "cms.site");
      assert.equal(site?.defaultLocale, "fr");
      assert.equal(site?.defaultCurrency, "eur");
    } finally {
      await fixture.close();
    }
  });

  it("rejects an invalid site before keeping an administrator", async () => {
    const fixture = await openAuth();
    try {
      await assert.rejects(
        () => fixture.runtime.call("POST public.install.setup", {
          body: installBody({ email: "owner@example.com", siteHost: "bad host" }),
        }),
        (error: unknown) => failure(error, 400, "cms_site_invalid"),
      );
      assert.equal(await fixture.database.prepare("select id from admin_accounts").first(), null);
      assert.equal(await fixture.database.prepare("select key from config_records where key = 'cms.site' and deleted_at is null").first(), null);
      assert.equal(
        await fixture.database.prepare("select id from member_identities where admin_account_id is not null").first(),
        null,
      );
      assert.equal(await (await fixture.app.cache()).get("install"), null);
      const created = await fixture.runtime.call("POST public.install.setup", {
        body: installBody({ email: "owner@example.com" }),
      });
      assert.equal(created.result.type, "json");
    } finally {
      await fixture.close();
    }
  });

  it("rolls back the administrator when the site host is already used", async () => {
    const fixture = await openAuth();
    try {
      await createCmsSiteService(fixture.database).create({
        remark: "Existing",
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [{ host: "example.com", canonicalPolicy: "independent" }],
      });
      await assert.rejects(
        () => fixture.runtime.call("POST public.install.setup", {
          body: installBody({ email: "owner@example.com" }),
        }),
        (error: unknown) => failure(error, 409, "cms_site_conflict"),
      );
      assert.equal(await fixture.database.prepare("select id from admin_accounts").first(), null);
      assert.equal(
        await fixture.database.prepare("select id from member_identities where admin_account_id is not null").first(),
        null,
      );
      assert.equal(await (await fixture.app.cache()).get("install"), null);
      const existing = await configJson<{ remark: string | null }>(fixture.database, "cms.site");
      assert.equal(existing?.remark, "Existing");
      await assert.rejects(
        () => fixture.runtime.call("POST public.install.setup", {
          body: installBody({ email: "owner@example.com", siteHost: "other.example" }),
        }),
        (error: unknown) => failure(error, 409, "cms_site_conflict"),
      );
      assert.equal((await configJson<{ remark: string | null }>(fixture.database, "cms.site"))?.remark, "Existing");
    } finally {
      await fixture.close();
    }
  });

  it("stores the install email without a verification ticket", async () => {
    const fixture = await openAuth();
    try {
      const created = await fixture.runtime.call("POST public.install.setup", {
        body: installBody({ email: " \u7528\u6237@Example.com " }),
      });
      assert.equal(created.result.type, "json");
      if (created.result.type !== "json") return;
      assert.equal((created.result.data as { email: string | null }).email, "\u7528\u6237@example.com");
    } finally {
      await fixture.close();
    }
  });

  it("links the installed administrator to an existing contact", async () => {
    const fixture = await openAuth();
    try {
      const userId = await insertAccount(fixture, "member", {
        account: "member",
        email: "owner@example.com",
        password: "member-password",
        name: "Member",
      });
      const created = await fixture.runtime.call("POST public.install.setup", {
        body: installBody({ email: " Owner@Example.com " }),
      });
      assert.equal(created.result.type, "json");
      if (created.result.type !== "json") return;
      const installed = created.result.data as { id: string; email: string | null };
      assert.equal(installed.email, "owner@example.com");
      const flow = JSON.parse(await (await fixture.app.cache()).get("install") ?? "null") as {
        accountId?: string;
      };
      assert.equal(flow.accountId, installed.id);
      const adminLink = await fixture.database
        .prepare("select identity_id from member_identities where admin_account_id = ?")
        .bind(installed.id)
        .first<{ identity_id: string }>();
      const userLink = await fixture.database
        .prepare("select identity_id from member_identities where member_account_id = ?")
        .bind(userId)
        .first<{ identity_id: string }>();
      assert.equal(adminLink?.identity_id, userLink?.identity_id);
      assert.equal(typeof adminLink?.identity_id, "string");
    } finally {
      await fixture.close();
    }
  });

  it("rejects installation when the contact belongs to different people", async () => {
    const fixture = await openAuth();
    try {
      const now = new Date().toISOString();
      const guestId = crypto.randomUUID();
      await fixture.database
        .prepare("insert into guest_accounts (id, email, name, created_at, updated_at) values (?, ?, null, ?, ?)")
        .bind(guestId, "shared@example.com", now, now)
        .run();
      await fixture.database
        .prepare("insert into member_identities (id, identity_id, guest_account_id, member_account_id, admin_account_id, \"match\", created_at) values (?, ?, ?, null, null, 'email', ?)")
        .bind(crypto.randomUUID(), "identity-guest", guestId, now)
        .run();
      const memberId = await insertAccount(fixture, "member", {
        account: "member",
        email: "shared@example.com",
        password: "member-password1",
        name: "Member",
      });
      await fixture.database
        .prepare("insert into member_identities (id, identity_id, guest_account_id, member_account_id, admin_account_id, \"match\", created_at) values (?, ?, null, ?, null, 'email', ?)")
        .bind(crypto.randomUUID(), "identity-member", memberId, now)
        .run();
      await assert.rejects(
        () => fixture.runtime.call("POST public.install.setup", {
          body: installBody({ email: "shared@example.com" }),
        }),
        (error: unknown) => failure(error, 409, "auth_contact_conflict"),
      );
      assert.equal(await fixture.database.prepare("select id from admin_accounts").first<{ id: string }>(), null);
      assert.equal(await (await fixture.app.cache()).get("install"), null);
      const created = await fixture.runtime.call("POST public.install.setup", {
        body: installBody({ email: "owner@example.com" }),
      });
      assert.equal(created.result.type, "json");
    } finally {
      await fixture.close();
    }
  });

  it("treats an inactive administrator as already installed", async () => {
    const fixture = await openAuth();
    try {
      await insertAccount(fixture, "admin", {
        account: "owner",
        password: "owner-password1",
        name: "Owner",
        status: "inactive",
      });
      const status = await fixture.runtime.call("GET public.install.status");
      assert.equal(status.result.type, "json");
      if (status.result.type !== "json") return;
      assert.deepEqual(status.result.data, { installed: true, skipLogin: false, ops: false });
      await assert.rejects(
        () => fixture.runtime.call("POST public.install.setup", {
          body: installBody({ account: "other", name: "Other", password: "other-password1" }),
        }),
        (error: unknown) => failure(error, 409, "install_already_configured"),
      );
      assert.equal(await (await fixture.app.cache()).get("install"), null);
    } finally {
      await fixture.close();
    }
  });

  it("rejects a skip-login flag that is not a boolean", () => {
    assert.throws(
      () => createServiceAppContext({
        environment: { NODE_ENV: "test", ADMIN_SKIP_LOGIN: "yes" },
        deployment: "standalone",
        mode: "test",
      }),
      /ADMIN_SKIP_LOGIN must be true, false, 1, or 0/,
    );
  });

  it("keeps skip login on while the remote proxy is on", async () => {
    const proxied = createServiceAppContext({
      environment: {
        NODE_ENV: "test",
        ADMIN_SKIP_LOGIN: "true",
        SERVICE_REMOTE_PROXY: "true",
      },
      deployment: "standalone",
      mode: "test",
    });
    assert.equal(proxied.configuration.adminSkipLogin, true);
    assert.equal(proxied.configuration.ops, true);
    const local = createServiceAppContext({
      environment: { NODE_ENV: "test", ADMIN_SKIP_LOGIN: "true" },
      deployment: "standalone",
      mode: "test",
    });
    assert.equal(local.configuration.adminSkipLogin, true);
    assert.equal(local.configuration.ops, false);
    const fixture = await openAuth();
    try {
      const status = await readInstallStatus({ ...fixture.app, configuration: proxied.configuration });
      assert.deepEqual(status, { installed: false, skipLogin: true, ops: true });
    } finally {
      await fixture.close();
    }
  });

  it("signs in the earliest active administrator from install status when skip login is on", async () => {
    const fixture = await openAuth({ ADMIN_SKIP_LOGIN: "true" });
    try {
      const before = await fixture.runtime.call("GET public.install.status");
      assert.equal(before.result.type, "json");
      if (before.result.type !== "json") return;
      assert.deepEqual(before.result.data, { installed: false, skipLogin: true, ops: false });
      assert.equal(before.headers.getSetCookie().some((line) => line.startsWith("sitenera_admin_")), false);
      await fixture.runtime.call("POST public.install.setup", { body: installBody() });
      const earlierId = await insertAccount(fixture, "admin", {
        account: "earlier",
        password: "earlier-password1",
        name: "Earlier",
      });
      await fixture.database
        .prepare("update admin_accounts set created_at = ? where id = ?")
        .bind("2000-01-01T00:00:00.000Z", earlierId)
        .run();
      const status = await fixture.runtime.call("GET public.install.status");
      assert.equal(status.result.type, "json");
      if (status.result.type !== "json") return;
      const body = status.result.data as {
        installed: boolean;
        skipLogin: boolean;
        user: { account: string };
        session: { account: string };
      };
      assert.equal(body.installed, true);
      assert.equal(body.skipLogin, true);
      assert.equal(body.user.account, "earlier");
      assert.equal(body.session.account, "earlier");
      const access = cookieValue(status.headers, "sitenera_admin_access");
      const refresh = cookieValue(status.headers, "sitenera_admin_refresh");
      const encoded = JSON.stringify(body);
      assert.equal(encoded.includes(access), false);
      assert.equal(encoded.includes(refresh), false);
      const listed = await fixture.runtime.call("GET admin.admin-session.list", {
        headers: { cookie: `sitenera_admin_access=${access}` },
      });
      assert.equal(listed.result.type, "json");
      if (listed.result.type !== "json") return;
      const sessions = (listed.result.data as {
        sessions: { current: boolean; deviceId: string; deviceName?: string }[];
      }).sessions;
      assert.equal(sessions.length, 1);
      assert.equal(sessions[0]?.current, true);
      assert.equal(sessions[0]?.deviceId, "skip-login");
      assert.equal(sessions[0]?.deviceName, "Skip login");
      const again = await fixture.runtime.call("GET public.install.status", {
        headers: { cookie: `sitenera_admin_refresh=${refresh}` },
      });
      assert.equal(again.result.type, "json");
      if (again.result.type !== "json") return;
      assert.deepEqual(again.result.data, { installed: true, skipLogin: true, ops: false });
      assert.equal(again.headers.getSetCookie().length, 0);
      const count = await fixture.database
        .prepare("select count(*) as count from admin_sessions where revoked_at is null")
        .first<{ count: number }>();
      assert.equal(Number(count?.count), 1);
      const passwordTicket = await sliderTicket(fixture, "admin-login");
      const passwordLogin = await fixture.runtime.call("POST public.admin-session.create", {
        body: {
          identifier: "earlier",
          password: "earlier-password1",
          verificationTicket: passwordTicket,
          deviceId: "browser",
        },
      });
      const passwordAccess = cookieValue(passwordLogin.headers, "sitenera_admin_access");
      const withPassword = await fixture.database
        .prepare("select count(*) as count from admin_sessions where revoked_at is null")
        .first<{ count: number }>();
      assert.equal(Number(withPassword?.count), 2);
      const replaced = await fixture.runtime.call("GET public.install.status");
      assert.equal(replaced.result.type, "json");
      if (replaced.result.type !== "json") return;
      const nextAccess = cookieValue(replaced.headers, "sitenera_admin_access");
      assert.notEqual(nextAccess, access);
      const previous = await fixture.runtime.call("GET admin.admin-session.list", {
        headers: { cookie: `sitenera_admin_access=${access}` },
      });
      assert.equal(previous.result.type, "json");
      const current = await fixture.runtime.call("GET admin.admin-session.list", {
        headers: { cookie: `sitenera_admin_access=${nextAccess}` },
      });
      assert.equal(current.result.type, "json");
      const passwordStill = await fixture.runtime.call("GET admin.admin-session.list", {
        headers: { cookie: `sitenera_admin_access=${passwordAccess}` },
      });
      assert.equal(passwordStill.result.type, "json");
      const openCount = await fixture.database
        .prepare("select count(*) as count from admin_sessions where revoked_at is null")
        .first<{ count: number }>();
      assert.equal(Number(openCount?.count), 3);
    } finally {
      await fixture.close();
    }
  });

  it("lets an agent cache token call admin routes and read Admin docs until it is deleted", async (testContext) => {
    const fixture = await openAuth();
    try {
      await insertAccount(fixture, "admin", {
        account: "admin",
        password: "admin-password",
        name: "Admin",
      });
      const ticket = await sliderTicket(fixture, "admin-login");
      const created = await fixture.runtime.call("POST public.admin-session.create", {
        body: { identifier: "admin", password: "admin-password", verificationTicket: ticket },
      });
      const access = cookieValue(created.headers, "sitenera_admin_access");
      const headers = { cookie: `sitenera_admin_access=${access}` };
      const before = await fixture.database
        .prepare("select count(*) as count from admin_sessions where revoked_at is null")
        .first<{ count: number }>();
      await assert.rejects(
        () => fixture.runtime.call("POST admin.admin-agent.create", {
          headers, body: { name: "Desk" },
        }),
        (error: unknown) => failure(error, 400, "invalid_input"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST admin.admin-agent.create", {
          headers, body: { name: "Desk", currentPassword: "incorrect" },
        }),
        (error: unknown) => failure(error, 403, "admin_current_password_invalid"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST admin.admin-agent.create", {
          headers, body: { name: "Desk", currentPassword: "admin-password" },
        }),
        (error: unknown) => failure(error, 429, "admin_password_check_rate_limited"),
      );
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const issued = await fixture.runtime.call("POST admin.admin-agent.create", {
        headers,
        body: { name: "Desk", currentPassword: "admin-password" },
      });
      assert.equal(issued.result.type, "json");
      assert.equal(issued.headers.getSetCookie().length, 0);
      if (issued.result.type !== "json") return;
      const credential = issued.result.data as {
        token: string;
        id: string;
        name: string;
        remark: string;
        accountId: string;
      };
      await assert.rejects(
        () => fixture.runtime.call("POST admin.admin-agent.create", {
          headers,
          body: { name: "   ", currentPassword: "admin-password" },
        }),
        (error: unknown) => failure(error, 400, "invalid_input"),
      );
      assert.match(credential.token, /^agt-/);
      assert.equal(credential.name, "Desk");
      assert.equal(credential.remark, "");
      const after = await fixture.database
        .prepare("select count(*) as count from admin_sessions where revoked_at is null")
        .first<{ count: number }>();
      assert.equal(Number(after?.count), Number(before?.count));
      const listed = await fixture.runtime.call("GET admin.admin-agent.list", { headers });
      assert.equal(listed.result.type, "json");
      if (listed.result.type !== "json") return;
      const credentials = (listed.result.data as {
        credentials: { id: string; name: string; remark: string; accountId: string }[];
      }).credentials;
      assert.equal(credentials.some((item) => item.id === credential.id && item.name === "Desk" && item.remark === ""), true);
      assert.equal(credentials.every((item) => !("token" in item) && !("tokenHash" in item)), true);
      await assert.rejects(
        () => fixture.runtime.call("PATCH admin.admin-agent.update", {
          headers,
          body: { id: credential.id, remark: "n".repeat(201) },
        }),
        (error: unknown) => failure(error, 400, "invalid_input"),
      );
      const updated = await fixture.runtime.call("PATCH admin.admin-agent.update", {
        headers,
        body: { id: credential.id, remark: "  Desk laptop  " },
      });
      assert.equal(updated.result.type, "json");
      if (updated.result.type !== "json") return;
      const updatedCredential = updated.result.data as { id: string; name: string; remark: string };
      assert.equal(updatedCredential.id, credential.id);
      assert.equal(updatedCredential.name, "Desk");
      assert.equal(updatedCredential.remark, "Desk laptop");
      assert.equal("token" in updatedCredential, false);
      await assert.rejects(
        () => fixture.runtime.call("PATCH admin.admin-agent.update", {
          headers,
          body: { id: "00000000-0000-4000-8000-000000000000", remark: "Missing" },
        }),
        (error: unknown) => failure(error, 404, "agent_token_not_found"),
      );
      const remarked = await fixture.runtime.call("GET admin.admin-agent.list", { headers });
      assert.equal(remarked.result.type, "json");
      if (remarked.result.type !== "json") return;
      const remarkedCredentials = (remarked.result.data as {
        credentials: { id: string; remark: string }[];
      }).credentials;
      assert.equal(remarkedCredentials.some((item) => item.id === credential.id && item.remark === "Desk laptop"), true);
      assert.equal(JSON.stringify(listed.result.data).includes(credential.token), false);
      const agentHeaders = { authorization: `Bearer ${credential.token}` };
      const gateway = createServiceGateway(fixture.runtime);
      const bridge = await gateway(new Request("http://127.0.0.1/_/admin/admin-assistant/tool", {
        method: "POST",
        headers: { ...agentHeaders, "content-type": "application/json" },
        body: JSON.stringify({ op: "list" }),
      }));
      assert.equal(bridge.status, 401);
      const service = createServer((request, response) => {
        const authorization = request.headers.authorization;
        void gateway(new Request(`http://127.0.0.1${request.url}`, {
          headers: authorization ? { authorization } : {},
        })).then(async (result) => {
          const body = await result.text();
          response.writeHead(result.status, Object.fromEntries(result.headers)).end(body);
        }).catch(() => response.writeHead(500).end());
      });
      await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
      testContext.after(() => service.close());
      const local = service.address();
      assert.ok(local && typeof local === "object");
      const readAgentDocument = createAgentDocumentHandler({
        serviceOrigin: `http://127.0.0.1:${local.port}`,
        documents: { "/llms.txt": "# Agent docs" },
      });
      assert.equal((await readAgentDocument("/llms.txt", "GET", null)).status, 404);
      const guide = await readAgentDocument("/llms.txt", "GET", agentHeaders.authorization);
      assert.equal(guide.status, 200);
      assert.equal(await guide.text(), "# Agent docs");
      await createCmsSiteService(fixture.database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "USD",
      });
      const site = await fixture.runtime.call("GET admin.cms-site.read", { headers: agentHeaders });
      assert.equal(site.result.type, "json");
      const still = await fixture.runtime.call("GET admin.admin-session.list", { headers });
      assert.equal(still.result.type, "json");
      await fixture.database
        .prepare("update admin_accounts set status = ? where id = ?")
        .bind("inactive", credential.accountId)
        .run();
      await assert.rejects(
        () => fixture.runtime.call("GET admin.cms-site.read", { headers: agentHeaders }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      assert.equal((await readAgentDocument("/llms.txt", "GET", agentHeaders.authorization)).status, 404);
      await fixture.database
        .prepare("update admin_accounts set status = ? where id = ?")
        .bind("active", credential.accountId)
        .run();
      const restored = await fixture.runtime.call("GET admin.cms-site.read", { headers: agentHeaders });
      assert.equal(restored.result.type, "json");
      assert.equal((await readAgentDocument("/llms.txt", "HEAD", agentHeaders.authorization)).status, 200);
      await assert.rejects(
        () => fixture.runtime.call("GET admin.cms-site.read", {
          headers: { authorization: "Bearer agt-missing" },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      const cleared = await fixture.runtime.call("PATCH admin.admin-agent.update", {
        headers,
        body: { id: credential.id, remark: "   " },
      });
      assert.equal(cleared.result.type, "json");
      if (cleared.result.type !== "json") return;
      assert.equal((cleared.result.data as { remark: string }).remark, "");
      const afterClear = await fixture.runtime.call("GET admin.cms-site.read", { headers: agentHeaders });
      assert.equal(afterClear.result.type, "json");
      const removed = await fixture.runtime.call("DELETE admin.admin-agent.delete", {
        headers,
        body: { id: credential.id },
      });
      assert.equal(removed.result.type, "json");
      assert.equal((await readAgentDocument("/llms.txt", "GET", agentHeaders.authorization)).status, 404);
      await assert.rejects(
        () => fixture.runtime.call("GET admin.cms-site.read", { headers: agentHeaders }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      const cookieStill = await fixture.runtime.call("GET admin.admin-agent.list", { headers });
      assert.equal(cookieStill.result.type, "json");
      if (cookieStill.result.type !== "json") return;
      const remaining = (cookieStill.result.data as { credentials: { id: string }[] }).credentials;
      assert.equal(remaining.some((item) => item.id === credential.id), false);
      await assert.rejects(
        () => fixture.runtime.call("DELETE admin.admin-agent.delete", {
          headers,
          body: { id: credential.id },
        }),
        (error: unknown) => failure(error, 404, "agent_token_not_found"),
      );
    } finally {
      await fixture.close();
    }
  });

  it("does not sign in a disabled administrator when skip login is on", async () => {
    const fixture = await openAuth({ ADMIN_SKIP_LOGIN: "true" });
    try {
      await insertAccount(fixture, "admin", {
        account: "owner",
        password: "owner-password1",
        name: "Owner",
        status: "inactive",
      });
      const status = await fixture.runtime.call("GET public.install.status");
      assert.equal(status.result.type, "json");
      if (status.result.type !== "json") return;
      assert.deepEqual(status.result.data, { installed: true, skipLogin: true, ops: false });
      assert.equal(status.headers.getSetCookie().length, 0);
    } finally {
      await fixture.close();
    }
  });

  it("refreshes access tokens without extending the login", async () => {
    const fixture = await openAuth();
    try {
      await insertAccount(fixture, "member", {
        account: "member",
        password: "member-password",
        name: "Member",
      });
      const ticket = await sliderTicket(fixture, "member-login");
      const created = await fixture.runtime.call("POST public.member-session.create", {
        body: {
          identifier: "member",
          password: "member-password",
          verificationTicket: ticket,
          deviceId: "device-a",
          clientType: "app",
        },
      });
      assert.equal(created.result.type, "json");
      if (created.result.type !== "json") return;
      const issued = created.result.data as {
        accessToken: string;
        refreshToken: string;
        accessExpiresAt: string;
        session: { expiresAt: string };
      };
      assert.match(issued.accessToken, /^at-/);
      assert.match(issued.refreshToken, /^rt-/);
      const stored = await fixture.database
        .prepare("select expires_at, last_seen_at from member_sessions")
        .first<{ expires_at: string; last_seen_at: string }>();
      assert.equal(issued.session.expiresAt, stored?.expires_at);
      await fixture.database
        .prepare("update member_sessions set last_seen_at = ?")
        .bind("2000-01-01T00:00:00.000Z")
        .run();
      await assert.rejects(
        () => fixture.runtime.call("GET member.member-session.read", {
          headers: {
            authorization: `Bearer ${issued.refreshToken}`,
            cookie: `sitenera_member_refresh=${issued.refreshToken}`,
          },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      const bearerRead = await fixture.runtime.call("GET member.member-session.read", {
        headers: { authorization: `Bearer ${issued.accessToken}` },
      });
      assert.equal(bearerRead.result.type, "json");
      const keys = await fixture.database
        .prepare("select access_token_hash from member_sessions")
        .all<{ access_token_hash: string }>();
      for (const row of keys.results ?? []) {
        await (await fixture.app.cache()).delete(`auth.member.access.${row.access_token_hash}`);
      }
      await assert.rejects(
        () => fixture.runtime.call("GET member.member-session.read", {
          headers: { authorization: `Bearer ${issued.accessToken}` },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      const refreshed = await fixture.runtime.call("POST public.member-session.refresh", {
        body: { refreshToken: issued.refreshToken },
      });
      assert.equal(refreshed.result.type, "json");
      if (refreshed.result.type !== "json") return;
      const next = refreshed.result.data as {
        accessToken: string;
        accessExpiresAt: string;
        refreshToken?: string;
        session: { expiresAt: string };
      };
      assert.equal(next.refreshToken, undefined);
      assert.match(next.accessToken, /^at-/);
      assert.notEqual(next.accessToken, issued.accessToken);
      assert.equal(next.session.expiresAt, stored?.expires_at);
      const seen = await fixture.database
        .prepare("select last_seen_at, expires_at from member_sessions")
        .first<{ last_seen_at: string; expires_at: string }>();
      assert.equal(seen?.expires_at, stored?.expires_at);
      assert.notEqual(seen?.last_seen_at, stored?.last_seen_at);
      const access = cookieValue(created.headers, "sitenera_member_access");
      const refresh = cookieValue(created.headers, "sitenera_member_refresh");
      await (await fixture.app.cache()).delete(
        `auth.member.access.${(await fixture.database.prepare("select access_token_hash from member_sessions").first<{ access_token_hash: string }>())?.access_token_hash}`,
      );
      const silent = await fixture.runtime.call("GET member.member-session.read", {
        headers: { cookie: `sitenera_member_refresh=${refresh}` },
      });
      assert.equal(silent.result.type, "json");
      assert.match(cookieValue(silent.headers, "sitenera_member_access"), /^at-/);
      assert.equal(silent.headers.getSetCookie().some((line) => line.startsWith("sitenera_member_refresh=")), false);
      const silentAccess = cookieValue(silent.headers, "sitenera_member_access");
      await fixture.runtime.call("DELETE member.member-session.delete", {
        headers: { authorization: `Bearer ${silentAccess}` },
      });
      await assert.rejects(
        () => fixture.runtime.call("GET member.member-session.read", {
          headers: { authorization: `Bearer ${silentAccess}` },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      await fixture.database.prepare("update member_sessions set revoked_at = ?").bind(new Date().toISOString()).run();
      await assert.rejects(
        () => fixture.runtime.call("POST public.member-session.refresh", {
          body: { refreshToken: issued.refreshToken },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      await assert.rejects(
        () => fixture.runtime.call("GET member.member-session.read", {
          headers: { cookie: `sitenera_member_refresh=${refresh}` },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      assert.ok(access);
    } finally {
      await fixture.close();
    }
  });

  it("resets a password from the emailed credential without revealing missing mailboxes", async () => {
    const fixture = await openAuth();
    try {
      const userId = await insertAccount(fixture, "member", {
        account: "member",
        email: "member@example.com",
        password: "member-password",
        name: "Member",
      });
      const missing = await fixture.runtime.call("POST public.member-profile.password-request", {
        body: { email: "missing@example.com" },
      });
      assert.equal(missing.result.type, "json");
      if (missing.result.type !== "json") return;
      assert.deepEqual(missing.result.data, { accepted: true });
      const cache = await fixture.app.cache();
      assert.equal(await cache.get(passwordResetAccountKey("member", userId)), null);
      const priorHash = "prior-hash";
      await cache.put(passwordResetKey("member", priorHash), userId, {
        expirationTtl: authPasswordResetMaxAgeSeconds,
      });
      await cache.put(passwordResetAccountKey("member", userId), priorHash, {
        expirationTtl: authPasswordResetMaxAgeSeconds,
      });
      const cached = await cacheFileCount(fixture.directory);
      await assert.rejects(
        () => fixture.runtime.call("POST public.member-profile.password-request", {
          body: { email: "member@example.com" },
        }),
        (error: unknown) => failure(error, 500, "internal_error"),
      );
      assert.equal(await cache.get(passwordResetKey("member", priorHash)), userId);
      assert.equal(await cache.get(passwordResetAccountKey("member", userId)), priorHash);
      assert.equal(await cacheFileCount(fixture.directory), cached);
      await assert.rejects(
        () => fixture.runtime.call("POST member.member-profile.password", {
          body: { password: "next-password" },
        }),
        (error: unknown) => failure(error, 401, "auth_session_required"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST admin.admin-profile.email", {
          body: { email: "owner@example.com", verificationTicket: "vt-missing" },
        }),
        (error: unknown) => failure(error, 401, "auth_session_required"),
      );
      const ticket = await sliderTicket(fixture, "member-login");
      const created = await fixture.runtime.call("POST public.member-session.create", {
        body: {
          identifier: "member",
          password: "member-password",
          verificationTicket: ticket,
        },
      });
      const access = cookieValue(created.headers, "sitenera_member_access");
      const credential = createPasswordResetToken();
      await storeResetCredential(fixture, "member", userId, credential);
      const reset = await fixture.runtime.call("POST public.member-profile.password-reset", {
        body: { credential, password: "reset-password" },
      });
      assert.equal(reset.result.type, "json");
      if (reset.result.type !== "json") return;
      assert.deepEqual(reset.result.data, { updated: true });
      await assert.rejects(
        () => fixture.runtime.call("GET member.member-session.read", {
          headers: { authorization: `Bearer ${access}` },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST public.member-profile.password-reset", {
          body: { credential, password: "another-password" },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      const nextTicket = await sliderTicket(fixture, "member-login");
      const session = await fixture.runtime.call("POST public.member-session.create", {
        body: {
          identifier: "member@example.com",
          password: "reset-password",
          verificationTicket: nextTicket,
        },
      });
      assert.equal(session.result.type, "json");
      const adminId = await insertAccount(fixture, "admin", {
        account: "admin",
        email: "admin@example.com",
        password: "admin-password",
        name: "Admin",
      });
      const adminTicket = await sliderTicket(fixture, "admin-login");
      const adminSession = await fixture.runtime.call("POST public.admin-session.create", {
        body: {
          identifier: "admin",
          password: "admin-password",
          verificationTicket: adminTicket,
        },
      });
      const adminAccess = cookieValue(adminSession.headers, "sitenera_admin_access");
      const adminCredential = createPasswordResetToken();
      await storeResetCredential(fixture, "admin", adminId, adminCredential);
      const adminReset = await fixture.runtime.call("POST public.admin-profile.password-reset", {
        body: { credential: adminCredential, password: "admin-reset" },
      });
      assert.equal(adminReset.result.type, "json");
      await assert.rejects(
        () => fixture.runtime.call("GET public.admin-session.read", {
          headers: { authorization: `Bearer ${adminAccess}` },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      const adminLogin = await sliderTicket(fixture, "admin-login");
      const adminAgain = await fixture.runtime.call("POST public.admin-session.create", {
        body: {
          identifier: "admin@example.com",
          password: "admin-reset",
          verificationTicket: adminLogin,
        },
      });
      assert.equal(adminAgain.result.type, "json");
    } finally {
      await fixture.close();
    }
  });

  it("replaces the previous reset credential after the email is sent", async () => {
    const fixture = await openAuth();
    try {
      const userId = await insertAccount(fixture, "member", {
        account: "member",
        email: "member@example.com",
        password: "member-password",
        name: "Member",
      });
      const cache = await fixture.app.cache();
      const priorHash = "prior-hash";
      await cache.put(passwordResetKey("member", priorHash), userId, {
        expirationTtl: authPasswordResetMaxAgeSeconds,
      });
      await cache.put(passwordResetAccountKey("member", userId), priorHash, {
        expirationTtl: authPasswordResetMaxAgeSeconds,
      });
      const messages: EmailMessage[] = [];
      await requestMemberPasswordReset(
        appWithEmail(fixture.app, async (message) => {
          messages.push(message);
          return { id: "sent" };
        }),
        " Member@Example.com ",
      );
      const credential = new URLSearchParams(messages[0]?.text?.split("\n").at(-1) ?? "").get("credential");
      assert.ok(credential);
      const tokenHash = await (await fixture.app.crypto()).digest(credential, authPasswordResetPurpose);
      assert.equal(await cache.get(passwordResetKey("member", priorHash)), null);
      assert.equal(await cache.get(passwordResetAccountKey("member", userId)), tokenHash);
      assert.equal(resetAccountId(await cache.get(passwordResetKey("member", tokenHash))), userId);
      await assert.rejects(
        () => fixture.runtime.call("POST public.admin-profile.password-reset", {
          body: { credential, password: "admin-reset" },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      assert.equal(resetAccountId(await cache.get(passwordResetKey("member", tokenHash))), userId);
      await fixture.database
        .prepare("update member_accounts set status = 'inactive' where id = ?")
        .bind(userId)
        .run();
      await assert.rejects(
        () => fixture.runtime.call("POST public.member-profile.password-reset", {
          body: { credential, password: "reset-password" },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      assert.equal(resetAccountId(await cache.get(passwordResetKey("member", tokenHash))), userId);
      await fixture.database
        .prepare("update member_accounts set status = 'active' where id = ?")
        .bind(userId)
        .run();
      const reset = await fixture.runtime.call("POST public.member-profile.password-reset", {
        body: { credential, password: "reset-password" },
      });
      assert.equal(reset.result.type, "json");
      assert.equal(await cache.get(passwordResetKey("member", tokenHash)), null);
      assert.equal(await cache.get(passwordResetAccountKey("member", userId)), null);
      const ticket = await sliderTicket(fixture, "member-login");
      const session = await fixture.runtime.call("POST public.member-session.create", {
        body: {
          identifier: "member",
          password: "reset-password",
          verificationTicket: ticket,
        },
      });
      assert.equal(session.result.type, "json");
    } finally {
      await fixture.close();
    }
  });

  it("drops a reset credential after the password or mailbox changes", async () => {
    const fixture = await openAuth();
    try {
      const userId = await insertAccount(fixture, "member", {
        account: "member",
        email: "member@example.com",
        password: "member-password",
        name: "Member",
      });
      const cache = await fixture.app.cache();
      const first = await issuedReset(fixture);
      assert.equal(resetAccountId(await cache.get(passwordResetKey("member", first.hash))), userId);
      const displaced = await issuedReset(fixture, async () => {
        await fixture.database
          .prepare("update member_accounts set password_hash = ? where id = ?")
          .bind("replaced-during-send", userId)
          .run();
        return { id: "sent" };
      });
      assert.equal(await cache.get(passwordResetKey("member", displaced.hash)), null);
      assert.equal(await cache.get(passwordResetAccountKey("member", userId)), first.hash);
      await changeMemberPassword(fixture.app, memberPrincipal(userId), "changed-password");
      assert.equal(await cache.get(passwordResetKey("member", first.hash)), null);
      assert.equal(await cache.get(passwordResetAccountKey("member", userId)), null);
      await assert.rejects(
        () => fixture.runtime.call("POST public.member-profile.password-reset", {
          body: { credential: first.credential, password: "later-password" },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      const kept = await issuedReset(fixture);
      const database = await fixture.app.database();
      await assert.rejects(
        () => resetMemberPassword({
          database: async () => ({
            prepare(sql: string) {
              const statement = database.prepare(sql);
              if (sql.includes("set password_hash")) {
                return { bind: () => ({ run: async () => { throw new Error("disk full"); } }) };
              }
              return statement;
            },
          }),
          crypto: () => fixture.app.crypto(),
          cache: () => fixture.app.cache(),
        } as Awaited<ReturnType<typeof openAuth>>["app"], kept.credential, "should-not-stick"),
        /disk full/,
      );
      assert.equal(resetAccountId(await cache.get(passwordResetKey("member", kept.hash))), userId);
      const recovered = await fixture.runtime.call("POST public.member-profile.password-reset", {
        body: { credential: kept.credential, password: "recovered-password" },
      });
      assert.equal(recovered.result.type, "json");
      const realDatabase = await fixture.app.database();
      const raced = await issuedReset(fixture);
      await assert.rejects(
        () => resetMemberPassword(
          resetApp(fixture, realDatabase, async () => {
            await realDatabase
              .prepare("update member_accounts set password_hash = ? where id = ?")
              .bind("changed-underfoot", userId)
              .run();
          }),
          raced.credential,
          "should-not-overwrite",
        ),
        (error: unknown) => error instanceof AuthRejected,
      );
      const racedRow = await fixture.database
        .prepare("select password_hash from member_accounts where id = ?")
        .bind(userId)
        .first<{ password_hash: string }>();
      assert.equal(racedRow?.password_hash, "changed-underfoot");
      assert.equal(await cache.get(passwordResetKey("member", raced.hash)), null);
      const suspended = await issuedReset(fixture);
      await assert.rejects(
        () => resetMemberPassword(
          resetApp(fixture, realDatabase, async () => {
            await realDatabase
              .prepare("update member_accounts set status = 'inactive' where id = ?")
              .bind(userId)
              .run();
          }),
          suspended.credential,
          "should-not-consume",
        ),
        (error: unknown) => error instanceof AuthRejected,
      );
      assert.equal(resetAccountId(await cache.get(passwordResetKey("member", suspended.hash))), userId);
      const suspendedRow = await fixture.database
        .prepare("select password_hash, status from member_accounts where id = ?")
        .bind(userId)
        .first<{ password_hash: string; status: string }>();
      assert.equal(suspendedRow?.password_hash, "changed-underfoot");
      assert.equal(suspendedRow?.status, "inactive");
      await fixture.database
        .prepare("update member_accounts set status = 'active' where id = ?")
        .bind(userId)
        .run();
      const superseded = await issuedReset(fixture);
      let replacement: { hash: string } | undefined;
      await assert.rejects(
        () => resetMemberPassword(
          resetApp(fixture, realDatabase, async () => {
            replacement = await issuedReset(fixture);
            await realDatabase
              .prepare("update member_accounts set status = 'inactive' where id = ?")
              .bind(userId)
              .run();
          }),
          superseded.credential,
          "should-not-restore",
        ),
        (error: unknown) => error instanceof AuthRejected,
      );
      assert.ok(replacement);
      assert.equal(await cache.get(passwordResetKey("member", superseded.hash)), null);
      assert.equal(resetAccountId(await cache.get(passwordResetKey("member", replacement.hash))), userId);
      assert.equal(await cache.get(passwordResetAccountKey("member", userId)), replacement.hash);
      await fixture.database
        .prepare("update member_accounts set status = 'active' where id = ?")
        .bind(userId)
        .run();
      const interrupted = await issuedReset(fixture);
      let newer: { hash: string } | undefined;
      await assert.rejects(
        () => resetMemberPassword({
          database: async () => ({
            prepare(sql: string) {
              const statement = realDatabase.prepare(sql);
              if (!sql.includes("set password_hash")) return statement;
              return {
                bind: () => ({
                  run: async () => {
                    newer = await issuedReset(fixture);
                    throw new Error("disk full");
                  },
                }),
              };
            },
          }),
          crypto: () => fixture.app.crypto(),
          cache: () => fixture.app.cache(),
        } as Awaited<ReturnType<typeof openAuth>>["app"], interrupted.credential, "should-not-stick"),
        /disk full/,
      );
      assert.ok(newer);
      assert.equal(await cache.get(passwordResetKey("member", interrupted.hash)), null);
      assert.equal(resetAccountId(await cache.get(passwordResetKey("member", newer.hash))), userId);
      assert.equal(await cache.get(passwordResetAccountKey("member", userId)), newer.hash);
      const drifted = await issuedReset(fixture);
      await assert.rejects(
        () => resetMemberPassword(
          resetApp(fixture, realDatabase, async () => {
            await realDatabase
              .prepare("update member_accounts set password_hash = ?, status = 'inactive' where id = ?")
              .bind("changed-and-suspended", userId)
              .run();
          }),
          drifted.credential,
          "should-stay-deleted",
        ),
        (error: unknown) => error instanceof AuthRejected,
      );
      assert.equal(await cache.get(passwordResetKey("member", drifted.hash)), null);
      const driftedRow = await fixture.database
        .prepare("select password_hash, status from member_accounts where id = ?")
        .bind(userId)
        .first<{ password_hash: string; status: string }>();
      assert.equal(driftedRow?.password_hash, "changed-and-suspended");
      assert.equal(driftedRow?.status, "inactive");
      await fixture.database
        .prepare("update member_accounts set status = 'active' where id = ?")
        .bind(userId)
        .run();
      const stale = await issuedReset(fixture);
      await fixture.database
        .prepare("update member_accounts set password_hash = ? where id = ?")
        .bind("stale-hash", userId)
        .run();
      await assert.rejects(
        () => fixture.runtime.call("POST public.member-profile.password-reset", {
          body: { credential: stale.credential, password: "after-stale" },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      assert.equal(await cache.get(passwordResetKey("member", stale.hash)), null);
      const next = await issuedReset(fixture);
      assert.equal(resetAccountId(await cache.get(passwordResetKey("member", next.hash))), userId);
      const ticket = await emailTicket(fixture, "member-email", "next@example.com");
      await changeMemberEmail(fixture.app, memberPrincipal(userId), {
        email: "next@example.com",
        verificationTicket: ticket,
      });
      assert.equal(await cache.get(passwordResetKey("member", next.hash)), null);
      await assert.rejects(
        () => fixture.runtime.call("POST public.member-profile.password-reset", {
          body: { credential: next.credential, password: "after-email" },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
    } finally {
      await fixture.close();
    }
  });

  it("resets an admin password from an email code after the puzzle", async () => {
    const fixture = await openAuth();
    try {
      await insertAccount(fixture, "admin", {
        account: "admin",
        email: "admin@example.com",
        password: "admin-password",
        name: "Admin",
      });
      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.issue", {
          body: {
            scene: "admin-password",
            method: "email",
            operationId: crypto.randomUUID(),
            email: "admin@example.com",
          },
        }),
        (error: unknown) => failure(error, 400, "challenge_invalid"),
      );
      const loginTicket = await sliderTicket(fixture, "admin-login");
      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.issue", {
          body: {
            scene: "admin-password",
            method: "email",
            operationId: crypto.randomUUID(),
            email: "admin@example.com",
            verificationTicket: loginTicket,
          },
        }),
        (error: unknown) => failure(error, 400, "challenge_invalid"),
      );
      const signedIn = await fixture.runtime.call("POST public.admin-session.create", {
        body: {
          identifier: "admin",
          password: "admin-password",
          verificationTicket: loginTicket,
        },
      });
      assert.equal(signedIn.result.type, "json");
      const access = cookieValue(signedIn.headers, "sitenera_admin_access");
      const missingTicket = await sliderTicket(fixture, "admin-password");
      const missing = await fixture.runtime.call("POST public.admin-profile.password-code", {
        body: { email: "missing@example.com", verificationTicket: missingTicket },
      });
      assert.equal(missing.result.type, "json");
      if (missing.result.type !== "json") return;
      const missingBody = missing.result.data as {
        accepted?: boolean;
        challengeId?: string;
        retryAfterSeconds?: number;
        emailMasked?: string;
      };
      assert.equal(missingBody.accepted, true);
      assert.match(missingBody.challengeId ?? "", /^[0-9a-f-]{36}$/i);
      assert.equal(missingBody.retryAfterSeconds, 120);
      assert.equal(missingBody.emailMasked, "m***@example.com");
      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.verify", {
          body: { challengeId: missingBody.challengeId, method: "email", code: "000000" },
        }),
        (error: unknown) => failure(error, 400, "challenge_invalid"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST public.admin-profile.password-code", {
          body: { email: "admin@example.com", verificationTicket: missingTicket },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      const puzzleTicket = await sliderTicket(fixture, "admin-password");
      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.issue", {
          body: {
            scene: "admin-password",
            method: "email",
            operationId: crypto.randomUUID(),
            email: "admin@example.com",
            verificationTicket: puzzleTicket,
          },
        }),
        (error: unknown) => failure(error, 400, "challenge_invalid"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST public.admin-profile.password-code", {
          body: { email: "admin@example.com", verificationTicket: puzzleTicket },
        }),
        (error: unknown) => failure(error, 500, "internal_error"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST public.admin-profile.password-code", {
          body: { email: "admin@example.com", verificationTicket: puzzleTicket },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      const messages: EmailMessage[] = [];
      const mailer = createChallengeService({
        dependencies: {
          database: fixture.database,
          crypto: await fixture.app.crypto(),
          config: { async get() { return undefined; } },
          async email() {
            return {
              async send(message) {
                messages.push(message);
                return { id: "message-id" };
              },
            };
          },
        },
        providers: challengeProviders,
      });
      const issued = await mailer.issue({
        method: "email",
        scene: "admin-password",
        operationId: crypto.randomUUID(),
        email: "admin@example.com",
        clientKey: "sitenera-test",
      });
      assert.equal(messages.length, 1);
      const cooledTicket = await sliderTicket(fixture, "admin-password");
      await assert.rejects(
        () => fixture.runtime.call("POST public.admin-profile.password-code", {
          body: { email: "admin@example.com", verificationTicket: cooledTicket },
        }),
        (error: unknown) => failure(error, 429, "challenge_rate_limited"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.refresh", {
          body: {
            challengeId: issued.challengeId,
            method: "email",
            operationId: crypto.randomUUID(),
          },
        }),
        (error: unknown) => failure(error, 404, "challenge_not_found"),
      );
      assert.equal(messages.length, 1);
      const code = messages[0]?.text?.match(/\d{6}/)?.[0] ?? "";
      const verified = await mailer.verify(issued.challengeId, { method: "email", code });
      const ticket = verified.ticket;
      const reset = await fixture.runtime.call("POST public.admin-profile.password-reset", {
        body: {
          email: "admin@example.com",
          verificationTicket: ticket,
          password: "admin-reset",
        },
      });
      assert.equal(reset.result.type, "json");
      if (reset.result.type !== "json") return;
      assert.deepEqual(reset.result.data, { updated: true });
      await assert.rejects(
        () => fixture.runtime.call("GET public.admin-session.read", {
          headers: { authorization: `Bearer ${access}` },
        }),
        (error: unknown) => failure(error, 401, "auth_session_invalid"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST public.admin-profile.password-reset", {
          body: {
            email: "admin@example.com",
            verificationTicket: ticket,
            password: "another-password",
          },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      const oldTicket = await sliderTicket(fixture, "admin-login");
      await assert.rejects(
        () => fixture.runtime.call("POST public.admin-session.create", {
          body: {
            identifier: "admin@example.com",
            password: "admin-password",
            verificationTicket: oldTicket,
          },
        }),
        (error: unknown) => failure(error, 401, "auth_credentials_invalid"),
      );
      const nextTicket = await sliderTicket(fixture, "admin-login");
      const session = await fixture.runtime.call("POST public.admin-session.create", {
        body: {
          identifier: "admin@example.com",
          password: "admin-reset",
          verificationTicket: nextTicket,
        },
      });
      assert.equal(session.result.type, "json");
    } finally {
      await fixture.close();
    }
  });

  it("changes an admin email only after the current and new addresses are verified", async () => {
    const fixture = await openAuth();
    try {
      await insertAccount(fixture, "admin", {
        account: "admin",
        email: "admin@example.com",
        password: "admin-password",
        name: "Admin",
      });
      const loginTicket = await sliderTicket(fixture, "admin-login");
      const session = await fixture.runtime.call("POST public.admin-session.create", {
        body: {
          identifier: "admin",
          password: "admin-password",
          verificationTicket: loginTicket,
        },
      });
      const access = cookieValue(session.headers, "sitenera_admin_access");
      const headers = { authorization: `Bearer ${access}` };
      const nextTicket = await emailTicket(fixture, "admin-email", "next@example.com");
      await assert.rejects(
        () => fixture.runtime.call("POST admin.admin-profile.email", {
          headers,
          body: { email: "next@example.com", verificationTicket: nextTicket },
        }),
        (error: unknown) => failure(error, 400, "challenge_invalid"),
      );
      const stillSignedIn = await fixture.runtime.call("GET admin.admin-profile.read", { headers });
      assert.equal(stillSignedIn.result.type, "json");
      if (stillSignedIn.result.type !== "json") return;
      assert.equal((stillSignedIn.result.data as { email?: string }).email, "admin@example.com");
      const currentTicket = await emailTicket(fixture, "admin-email", "admin@example.com");
      const updated = await fixture.runtime.call("POST admin.admin-profile.email", {
        headers,
        body: {
          email: "next@example.com",
          verificationTicket: nextTicket,
          currentVerificationTicket: currentTicket,
        },
      });
      assert.equal(updated.result.type, "json");
      if (updated.result.type !== "json") return;
      assert.equal((updated.result.data as { email?: string }).email, "next@example.com");
      const cached = await (await fixture.app.auth()).readAccess("admin", access);
      assert.equal(cached?.user.email, "next@example.com");
    } finally {
      await fixture.close();
    }
  });

  it("requires the current password before binding a first recovery email", async () => {
    const fixture = await openAuth();
    try {
      await insertAccount(fixture, "admin", {
        account: "admin", password: "admin-password", name: "Admin",
      });
      const loginTicket = await sliderTicket(fixture, "admin-login");
      const session = await fixture.runtime.call("POST public.admin-session.create", {
        body: { identifier: "admin", password: "admin-password", verificationTicket: loginTicket },
      });
      const access = cookieValue(session.headers, "sitenera_admin_access");
      const headers = { cookie: `sitenera_admin_access=${access}` };
      const email = "recovery@example.com";
      const verificationTicket = await emailTicket(fixture, "admin-email", email);
      const body = { email, verificationTicket };
      await assert.rejects(
        () => fixture.runtime.call("POST admin.admin-profile.email", { headers, body }),
        (error: unknown) => failure(error, 403, "admin_current_password_required"),
      );
      const updated = await fixture.runtime.call("POST admin.admin-profile.email", {
        headers, body: { ...body, currentPassword: "admin-password" },
      });
      assert.equal(updated.result.type, "json");
      if (updated.result.type === "json") {
        assert.equal((updated.result.data as { email: string }).email, email);
      }
    } finally {
      await fixture.close();
    }
  });

  it("changes an admin login account when the name is not already used", async () => {
    const fixture = await openAuth();
    try {
      await insertAccount(fixture, "admin", {
        account: "admin",
        email: "admin@example.com",
        password: "admin-password",
        name: "Admin",
      });
      await insertAccount(fixture, "admin", {
        account: "taken",
        email: "taken@example.com",
        password: "admin-password",
        name: "Taken",
      });
      const loginTicket = await sliderTicket(fixture, "admin-login");
      const session = await fixture.runtime.call("POST public.admin-session.create", {
        body: {
          identifier: "admin",
          password: "admin-password",
          verificationTicket: loginTicket,
        },
      });
      const access = cookieValue(session.headers, "sitenera_admin_access");
      const headers = { authorization: `Bearer ${access}` };
      await assert.rejects(
        () => fixture.runtime.call("PATCH admin.admin-profile.update", {
          headers,
          body: { account: "taken" },
        }),
        (error: unknown) => failure(error, 409, "auth_account_conflict"),
      );
      const unchanged = await fixture.runtime.call("GET admin.admin-profile.read", { headers });
      assert.equal(unchanged.result.type, "json");
      if (unchanged.result.type !== "json") return;
      assert.equal((unchanged.result.data as { account?: string }).account, "admin");
      const updated = await fixture.runtime.call("PATCH admin.admin-profile.update", {
        headers,
        body: { account: "owner", name: "Owner" },
      });
      assert.equal(updated.result.type, "json");
      if (updated.result.type !== "json") return;
      assert.equal((updated.result.data as { account?: string }).account, "owner");
      assert.equal((updated.result.data as { name?: string }).name, "Owner");
      const signedIn = await fixture.runtime.call("GET public.admin-session.read", { headers });
      assert.equal(signedIn.result.type, "json");
      if (signedIn.result.type !== "json") return;
      const user = (signedIn.result.data as { user?: { account?: string } }).user;
      assert.equal(user?.account, "owner");
      const cached = await (await fixture.app.auth()).readAccess("admin", access);
      assert.equal(cached?.user.account, "owner");
      assert.equal(cached?.user.name, "Owner");
    } finally {
      await fixture.close();
    }
  });

  it("changes an admin password without rewriting the display name", async () => {
    const fixture = await openAuth();
    try {
      await insertAccount(fixture, "admin", {
        account: "admin",
        email: "admin@example.com",
        password: "admin-password",
        name: "Admin",
      });
      const loginTicket = await sliderTicket(fixture, "admin-login");
      const session = await fixture.runtime.call("POST public.admin-session.create", {
        body: {
          identifier: "admin",
          password: "admin-password",
          verificationTicket: loginTicket,
        },
      });
      const access = cookieValue(session.headers, "sitenera_admin_access");
      const headers = { authorization: `Bearer ${access}` };
      await assert.rejects(
        () => fixture.runtime.call("POST admin.admin-profile.password", {
          headers, body: { password: "next-password1" },
        }),
        (error: unknown) => failure(error, 400, "invalid_input"),
      );
      await assert.rejects(
        () => fixture.runtime.call("POST admin.admin-profile.password", {
          headers, body: { currentPassword: "incorrect", password: "next-password1" },
        }),
        (error: unknown) => failure(error, 403, "admin_current_password_invalid"),
      );
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const updated = await fixture.runtime.call("POST admin.admin-profile.password", {
        headers,
        body: { currentPassword: "admin-password", password: "next-password1" },
      });
      assert.equal(updated.result.type, "json");
      if (updated.result.type !== "json") return;
      const profile = updated.result.data as { name?: string; account?: string };
      assert.equal(profile.name, "Admin");
      assert.equal(profile.account, "admin");
      const read = await fixture.runtime.call("GET admin.admin-profile.read", { headers });
      assert.equal(read.result.type, "json");
      if (read.result.type !== "json") return;
      const stored = read.result.data as { name?: string; account?: string };
      assert.equal(stored.name, "Admin");
      assert.equal(stored.account, "admin");
    } finally {
      await fixture.close();
    }
  });

  it("keeps OPS access closed until the admin turns it on", async () => {
    const fixture = await openAuth();
    try {
      await insertAccount(fixture, "admin", {
        account: "admin",
        email: "admin@example.com",
        password: "admin-password",
        name: "Admin",
      });
      const loginTicket = await sliderTicket(fixture, "admin-login");
      const session = await fixture.runtime.call("POST public.admin-session.create", {
        body: {
          identifier: "admin",
          password: "admin-password",
          verificationTicket: loginTicket,
        },
      });
      const access = cookieValue(session.headers, "sitenera_admin_access");
      const headers = { authorization: `Bearer ${access}` };
      const read = await fixture.runtime.call("GET admin.admin-profile.read", { headers });
      assert.equal(read.result.type, "json");
      if (read.result.type !== "json") return;
      assert.equal((read.result.data as { opsAccess?: boolean }).opsAccess, false);
      const opened = await fixture.runtime.call("POST admin.admin-profile.ops", {
        headers,
        body: { enabled: true },
      });
      assert.equal(opened.result.type, "json");
      if (opened.result.type !== "json") return;
      assert.equal((opened.result.data as { opsAccess?: boolean }).opsAccess, true);
      const again = await fixture.runtime.call("GET admin.admin-profile.read", { headers });
      assert.equal(again.result.type, "json");
      if (again.result.type !== "json") return;
      assert.equal((again.result.data as { opsAccess?: boolean }).opsAccess, true);
      assert.equal("opsKeyHint" in (again.result.data as object), false);
      const issued = await fixture.runtime.call("POST admin.admin-profile.ops-key", { headers });
      assert.equal(issued.result.type, "json");
      if (issued.result.type !== "json") return;
      const issuedBody = issued.result.data as { opsAccess?: boolean; opsKey?: string; opsKeyHint?: string };
      assert.equal(issuedBody.opsAccess, true);
      assert.match(issuedBody.opsKey ?? "", /^ops-[0-9a-f]{32}$/);
      const opsKey = issuedBody.opsKey ?? "";
      const hint = `${opsKey.slice(0, 11)}***${opsKey.slice(-6)}`;
      assert.equal(issuedBody.opsKeyHint, hint);
      const afterIssue = await fixture.runtime.call("GET admin.admin-profile.read", { headers });
      assert.equal(afterIssue.result.type, "json");
      if (afterIssue.result.type !== "json") return;
      const storedProfile = afterIssue.result.data as { opsKeyHint?: string };
      assert.equal(storedProfile.opsKeyHint, hint);
      assert.equal("opsKey" in (afterIssue.result.data as object), false);
      assert.equal(JSON.stringify(afterIssue.result.data).includes(opsKey), false);
      const configRead = await fixture.runtime.call("GET admin.config.read", {
        headers,
        query: { key: "bridge.ops" },
      });
      assert.equal(configRead.result.type, "json");
      if (configRead.result.type !== "json") return;
      const configBody = configRead.result.data as { visibility?: string; value?: { enabled?: boolean; key?: string } };
      assert.equal(configBody.visibility, "private");
      assert.equal(configBody.value?.enabled, true);
      assert.equal(configBody.value?.key, hint);
      assert.equal(JSON.stringify(configRead.result.data).includes(opsKey), false);
      const configList = await fixture.runtime.call("GET admin.config.list", {
        headers,
        query: { key: "bridge.ops" },
      });
      assert.equal(configList.result.type, "json");
      if (configList.result.type !== "json") return;
      const listed = configList.result.data as { items?: { value?: { key?: string } }[] };
      assert.equal(listed.items?.[0]?.value?.key, hint);
      assert.equal(JSON.stringify(configList.result.data).includes(opsKey), false);
      await assert.rejects(
        () => fixture.runtime.call("GET public.config.get", { query: { key: "bridge.ops" } }),
        (error: unknown) => failure(error, 404, "config_not_found"),
      );
      const closed = await fixture.runtime.call("POST admin.admin-profile.ops", {
        headers,
        body: { enabled: false },
      });
      assert.equal(closed.result.type, "json");
      if (closed.result.type !== "json") return;
      const closedBody = closed.result.data as { opsAccess?: boolean; opsKeyHint?: string };
      assert.equal(closedBody.opsAccess, false);
      assert.equal(closedBody.opsKeyHint, hint);
      assert.equal("opsKey" in (closed.result.data as object), false);
      const reopened = await fixture.runtime.call("POST admin.admin-profile.ops", {
        headers,
        body: { enabled: true },
      });
      assert.equal(reopened.result.type, "json");
      if (reopened.result.type !== "json") return;
      const reopenedBody = reopened.result.data as { opsAccess?: boolean; opsKeyHint?: string };
      assert.equal(reopenedBody.opsAccess, true);
      assert.equal(reopenedBody.opsKeyHint, hint);
      const rotated = await fixture.runtime.call("POST admin.admin-profile.ops-key", { headers });
      assert.equal(rotated.result.type, "json");
      if (rotated.result.type !== "json") return;
      const rotatedBody = rotated.result.data as { opsKey?: string; opsKeyHint?: string };
      assert.notEqual(rotatedBody.opsKey, opsKey);
      assert.equal(
        rotatedBody.opsKeyHint,
        `${rotatedBody.opsKey?.slice(0, 11)}***${rotatedBody.opsKey?.slice(-6)}`,
      );
      const afterRotate = await fixture.runtime.call("GET admin.admin-profile.read", { headers });
      assert.equal(afterRotate.result.type, "json");
      if (afterRotate.result.type !== "json") return;
      assert.equal((afterRotate.result.data as { opsKeyHint?: string }).opsKeyHint, rotatedBody.opsKeyHint);
      assert.ok(rotatedBody.opsKey);
      assert.equal(JSON.stringify(afterRotate.result.data).includes(opsKey), false);
      assert.equal(JSON.stringify(afterRotate.result.data).includes(rotatedBody.opsKey), false);
    } finally {
      await fixture.close();
    }
  });

});

function installBody(input: Record<string, unknown> = {}) {
  return {
    account: "owner",
    name: "Owner",
    password: "owner-password1",
    siteName: "Primary",
    defaultLocale: "en-us",
    defaultCurrency: "usd",
    siteHost: "example.com",
    ...input,
  };
}

function memberPrincipal(accountId: string): AuthPrincipal {
  return {
    audience: "member",
    sessionId: "session",
    accountId,
    expiresAt: "2999-01-01T00:00:00.000Z",
    user: {
      id: accountId,
      account: "member",
      name: "Member",
      email: "member@example.com",
      status: "active",
    },
    variables: {},
  };
}

async function issuedReset(
  fixture: Awaited<ReturnType<typeof openAuth>>,
  send?: (message: EmailMessage) => Promise<{ id: string }>,
) {
  const messages: EmailMessage[] = [];
  await requestMemberPasswordReset(
    appWithEmail(fixture.app, async (message) => {
      messages.push(message);
      return send ? send(message) : { id: "sent" };
    }),
    "member@example.com",
  );
  const credential = new URLSearchParams(messages[0]?.text?.split("\n").at(-1) ?? "").get("credential");
  assert.ok(credential);
  assert.equal(messages[0]?.html?.includes("<a "), false);
  assert.match(messages[0]?.html ?? "", /<code>credential=/);
  return {
    credential,
    hash: await (await fixture.app.crypto()).digest(credential, authPasswordResetPurpose),
  };
}

function resetApp(
  fixture: Awaited<ReturnType<typeof openAuth>>,
  database: Awaited<ReturnType<Awaited<ReturnType<typeof openAuth>>["app"]["database"]>>,
  beforePasswordWrite: () => Promise<void>,
) {
  return {
    database: async () => ({
      prepare(sql: string) {
        const statement = database.prepare(sql);
        if (!sql.includes("set password_hash")) return statement;
        return {
          bind: (...values: unknown[]) => ({
            run: async () => {
              await beforePasswordWrite();
              return statement.bind(...values).run();
            },
          }),
        };
      },
    }),
    crypto: () => fixture.app.crypto(),
    cache: () => fixture.app.cache(),
  } as Awaited<ReturnType<typeof openAuth>>["app"];
}

function appWithEmail(
  app: Awaited<ReturnType<typeof openAuth>>["app"],
  send: (message: EmailMessage) => Promise<{ id: string }>,
) {
  return {
    database: () => app.database(),
    crypto: () => app.crypto(),
    cache: () => app.cache(),
    email: async () => ({ send }),
  } as typeof app;
}

async function storeResetCredential(
  fixture: Awaited<ReturnType<typeof openAuth>>,
  audience: "member" | "admin",
  accountId: string,
  credential: string,
) {
  const row = await fixture.database
    .prepare(`select password_hash, email from ${audience}_accounts where id = ?`)
    .bind(accountId)
    .first<{ password_hash: string; email: string | null }>();
  assert.ok(row);
  await (await fixture.app.cache()).put(
    passwordResetKey(audience, await (await fixture.app.crypto()).digest(credential, authPasswordResetPurpose)),
    JSON.stringify({ accountId, passwordHash: row.password_hash, email: row.email }),
    { expirationTtl: authPasswordResetMaxAgeSeconds },
  );
}

function resetAccountId(raw: string | null) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { accountId?: unknown };
    return typeof parsed.accountId === "string" ? parsed.accountId : null;
  } catch {
    return null;
  }
}

function passwordResetKey(audience: "member" | "admin", tokenHash: string) {
  return `auth.${audience}.password-reset.${tokenHash}`;
}

function passwordResetAccountKey(audience: "member" | "admin", accountId: string) {
  return `auth.${audience}.password-reset.account.${accountId}`;
}

async function cacheFileCount(directory: string) {
  const names = await readdir(join(directory, "cache"), { recursive: true });
  return names.filter((name) => String(name).endsWith(".json")).length;
}

async function configJson<T>(database: { prepare(sql: string): { bind(...values: unknown[]): { first<R>(): Promise<R | null>; all<R>(): Promise<{ results?: R[] }> } } }, key: string) {
  const row = await database.prepare("select value_raw from config_records where key = ? and deleted_at is null").bind(key).first<{ value_raw: string }>();
  return row ? JSON.parse(row.value_raw) as T : null;
}

function failure(error: unknown, status: number, code: string) {
  return error instanceof ServiceFailure && error.status === status && error.code === code;
}

function cookieValue(headers: Headers, name: string) {
  const value = new RegExp(`${name}=([^;]+)`).exec(cookieLine(headers, name))?.[1];
  assert.ok(value);
  return decodeURIComponent(value);
}

function cookieLine(headers: Headers, name: string) {
  const line = headers.getSetCookie().find((item) => item.startsWith(`${name}=`));
  assert.ok(line);
  return line;
}

async function seedPublicInstallEnums(database: Awaited<ReturnType<typeof openAuth>>["database"]) {
  await database
    .prepare("insert into enum_catalogs (key, visibility) values (?, 'public'), (?, 'public')")
    .bind("locale", "currency")
    .run();
  await database
    .prepare(
      "insert into enum_records (key, code, label, status, sort_order) values (?, ?, ?, 'active', ?), (?, ?, ?, 'active', ?)",
    )
    .bind("locale", "en-us", "English (United States)", 10, "currency", "usd", "US Dollar (USD)", 10)
    .run();
}

async function openAuth(environment: Record<string, string> = {}, options: { seedEnums?: boolean } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-auth-"));
  const app = createServiceAppContext({
    environment: {
      NODE_ENV: "test",
      DATABASE_FILE: join(directory, "default.sqlite"),
      APP_KEY: rootKey,
      CACHE_DIR: join(directory, "cache"),
      ...environment,
    },
    deployment: "standalone",
    mode: "test",
  });
  const database = await app.database();
  for (const statement of renderSqlSchema(applicationDatabaseSchema)
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)) {
    await database.prepare(statement).run();
  }
  if (options.seedEnums !== false) await seedPublicInstallEnums(database);
  return {
    app,
    database,
    directory,
    runtime: await openServiceRuntime(application, app),
    async close() {
      await database.close?.();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function insertAccount(
  fixture: Awaited<ReturnType<typeof openAuth>>,
  audience: "member" | "admin",
  input: {
    account: string;
    password: string;
    name: string;
    email?: string;
    status?: string;
  },
) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const passwordHash = await (await fixture.app.crypto()).hashPassword(input.password);
  await fixture.database
    .prepare(
      `insert into ${audience}_accounts (id, account, email, name, password_hash, status, last_login_at, created_at, updated_at) values (?, ?, ?, ?, ?, ?, null, ?, ?)`,
    )
    .bind(
      id,
      input.account,
      input.email?.trim().toLowerCase() ?? null,
      input.name,
      passwordHash,
      input.status ?? "active",
      now,
      now,
    )
    .run();
  return id;
}

async function sliderTicket(fixture: Awaited<ReturnType<typeof openAuth>>, scene: string) {
  const challenge = await fixture.app.challenge();
  const issued = await challenge.issue({
    method: "slider",
    scene,
    operationId: crypto.randomUUID(),
  });
  const row = await fixture.database
    .prepare("select payload_ciphertext from challenge_slider where id = ?")
    .bind(issued.challengeId)
    .first<{ payload_ciphertext: string }>();
  const payload = JSON.parse(
    await (await fixture.app.crypto()).decrypt(row!.payload_ciphertext, "challenge.slider"),
  ) as { slider: { solutionX: number } };
  const verified = await challenge.verify(issued.challengeId, {
    method: "slider",
    responseX: payload.slider.solutionX,
  });
  return verified.ticket;
}

async function emailTicket(
  fixture: Awaited<ReturnType<typeof openAuth>>,
  scene: string,
  email: string,
) {
  const messages: EmailMessage[] = [];
  const challenge = createChallengeService({
    dependencies: {
      database: fixture.database,
      crypto: await fixture.app.crypto(),
      config: { async get() { return undefined; } },
      async email() {
        return {
          async send(message) {
            messages.push(message);
            return { id: "message-id" };
          },
        };
      },
    },
    providers: challengeProviders,
  });
  const issued = await challenge.issue({
    method: "email",
    scene,
    operationId: crypto.randomUUID(),
    email,
    clientKey: "sitenera-test",
  });
  if (issued.method !== "email") throw new Error("Email challenge was not issued");
  const code = messages[0]?.text?.match(/\d{6}/)?.[0] ?? "";
  const verified = await challenge.verify(issued.challengeId, { method: "email", code });
  return verified.ticket;
}
