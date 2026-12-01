import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { openEmail } from "@platform/email/index.ts";
import { handleServiceRequest } from "@sitenera/service/gateway.ts";
import type { ServiceHost } from "@platform/service/host.ts";
import { renderEmailData, stuffSmtpDots } from "@platform/email/message.ts";
import { deliverSmtp, type SmtpStream } from "@platform/email/smtp.ts";
import { createEmailTransport } from "@platform/email/standalone.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { appMiddlewares, appScopeMiddlewares } from "@service/app/middlewares.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { createAppContext } from "@service/common/app/context.ts";
import { issueAccess, openSession } from "@service/common/auth/issue.ts";
import { defineCapability } from "@service/common/capability/index.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { adminRealm } from "@service/features/admin/realm.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { parseEmailAccount, readEmailAccountDraft } from "@service/common/email/account.ts";
import { loadEmailSubmission } from "@service/common/email/capability.ts";
import { emailPurposes, type EmailAccount, type EmailSubmission } from "@service/common/email/contracts.ts";
import { createEmailService } from "@service/common/email/service.ts";
import { createEmailUsageStore, type EmailUsageStore } from "@service/common/email/usage.ts";
import { appCapabilities } from "@service/app/capabilities.ts";

const adminApplication = defineServiceApplication({
  modules: appRouteModules,
  middleware: appMiddlewares,
  scopes: appScopeMiddlewares,
});
const rootKey = "0123456789abcdef0123456789abcdef";

const account: EmailAccount = Object.freeze({
  host: "smtp.example.com",
  port: 465,
  security: "tls",
  username: "sender@example.com",
  from: Object.freeze({
    email: "sender@example.com",
    name: "ExampleSender",
  }),
});

const storedAccount = Object.freeze({
  ...account,
  password: "auth-code",
});

describe("email account", () => {
  it("reads the smtp host from config", () => {
    assert.deepEqual(parseEmailAccount({
      host: "SMTP.EXAMPLE.COM",
      port: 465,
      security: "tls",
      username: "sender@example.com",
      password: "  auth-code  ",
      from: { email: "sender@example.com", name: "ExampleSender" },
    }), storedAccount);
    assert.throws(() => parseEmailAccount(account), /Invalid email account/);
    assert.deepEqual(readEmailAccountDraft(account), {
      host: account.host,
      port: account.port,
      username: account.username,
      from: account.from,
    });
    assert.equal(readEmailAccountDraft({ host: "not a host", port: 0 }), undefined);
  });

  it("rejects an account without a host, with another security mode, or a public shape", () => {
    assert.throws(() => parseEmailAccount({ ...account, host: "" }), /Invalid email account/);
    assert.throws(() => parseEmailAccount({ ...account, port: 0 }), /Invalid email account/);
    assert.throws(
      () => parseEmailAccount({ ...account, security: "starttls" }),
      /Invalid email account/,
    );
    assert.throws(
      () => parseEmailAccount({ ...account, username: "not-an-email" }),
      /Invalid email account/,
    );
    assert.throws(
      () => parseEmailAccount({ ...account, username: "bad>@sitenera.com" }),
      /Invalid email account/,
    );
  });
});

describe("email service", () => {
  it("sends with the configured from address", async () => {
    let submission: EmailSubmission | undefined;
    let current = account;
    const recorded: string[] = [];
    const email = createEmailService({
      async deliver(message) {
        submission = { account: current, password: "auth-code", message };
        return { id: "<message@sitenera.com>" };
      },
      usage: recordingUsage(recorded),
    });
    const receipt = await email.send({
      purpose: emailPurposes.adminTest,
      to: { email: "recipient@example.com", name: "Office" },
      subject: "\u6536\u5230\u8be2\u76d8",
      text: " hello ",
      replyTo: { email: "visitor@example.com" },
    });
    assert.equal(receipt.id, "<message@sitenera.com>");
    assert.equal(submission?.account.from.email, "sender@example.com");
    assert.equal(submission?.password, "auth-code");
    assert.deepEqual(submission?.message.to, [
      { email: "recipient@example.com", name: "Office" },
    ]);
    assert.equal(submission?.message.text, "hello");
    assert.equal(submission?.message.replyTo?.email, "visitor@example.com");
    current = {
      ...account,
      username: "next@sitenera.com",
      from: { email: "next@sitenera.com", name: "Next" },
    };
    await email.send({
      purpose: emailPurposes.challenge,
      to: { email: "recipient@example.com" },
      subject: "Hi",
      text: "Hello",
    });
    assert.equal(submission?.account.from.email, "next@sitenera.com");
    assert.deepEqual(recorded, [emailPurposes.adminTest, emailPurposes.challenge]);
  });

  it("rejects an empty body, a broken recipient, and a folded subject", async () => {
    const recorded: string[] = [];
    const email = createEmailService({
      async deliver() { return { id: "unused" }; },
      usage: recordingUsage(recorded),
    });
    await assert.rejects(
      () => email.send({ purpose: "notification", to: { email: "recipient@example.com" }, subject: "Hi", text: " " }),
      /Email body is required/,
    );
    await assert.rejects(
      () => email.send({ purpose: "notification", to: { email: "bad" }, subject: "Hi", text: "Hello" }),
      /Invalid email recipient/,
    );
    await assert.rejects(
      () => email.send({ purpose: "notification", to: { email: "bad>@sitenera.com" }, subject: "Hi", text: "Hello" }),
      /Invalid email recipient/,
    );
    await assert.rejects(
      () => email.send({
        purpose: "notification",
        to: { email: "recipient@example.com" },
        subject: "Hello\nthere",
        text: "Hello",
      }),
      /Invalid email subject/,
    );
    await assert.rejects(
      () => email.send({
        purpose: "Admin.test",
        to: { email: "recipient@example.com" },
        subject: "Hi",
        text: "Hello",
      }),
      /Invalid email purpose/,
    );
    assert.deepEqual(recorded, []);
  });

  it("keeps the receipt when the usage write fails and skips a rejected send", async () => {
    let sends = 0;
    const email = createEmailService({
      async deliver() {
        sends += 1;
        if (sends === 1) throw new Error("smtp down");
        return { id: "<kept@sitenera.com>" };
      },
      usage: {
        async record() {
          throw new Error("usage down");
        },
        async list() {
          return emptyUsage();
        },
      },
    });
    await assert.rejects(
      () => email.send({
        purpose: emailPurposes.adminTest,
        to: { email: "recipient@example.com" },
        subject: "Hi",
        text: "Hello",
      }),
      /smtp down/,
    );
    const receipt = await email.send({
      purpose: emailPurposes.adminTest,
      to: { email: "recipient@example.com" },
      subject: "Hi",
      text: "Hello",
    });
    assert.equal(receipt.id, "<kept@sitenera.com>");
    assert.equal(sends, 2);
  });
});

describe("email message", () => {
  it("uses the account from address and stuffs smtp dots", () => {
    const rendered = renderEmailData({
      account,
      password: "auth-code",
      message: {
        to: [{ email: "recipient@example.com" }],
        subject: "Hello, world",
        text: "line",
      },
    });
    assert.match(rendered, /^From: ExampleSender <sender@example.com>\r\n/m);
    assert.match(rendered, /Subject: Hello, world\r\n/);
    const encoded = renderEmailData({
      account: { ...account, from: { email: account.from.email, name: "\u6c38\u51a0" } },
      password: "auth-code",
      message: {
        to: [{ email: "recipient@example.com" }],
        subject: "\u6536\u5230\u8be2\u76d8",
        text: "\u6b63\u6587",
        html: "<p>\u6b63\u6587</p>",
      },
    });
    assert.match(encoded, /Subject: =\?UTF-8\?B\?/);
    assert.match(encoded, /Content-Type: multipart\/alternative/);
    assert.equal(stuffSmtpDots(".\r\nhidden"), "..\r\nhidden");
    assert.equal(decodeBase64Body(renderEmailData({
      account,
      password: "auth-code",
      message: {
        to: [{ email: "recipient@example.com" }],
        subject: "Hi",
        text: "a\nb\r\nc\rd",
      },
    })), "a\r\nb\r\nc\r\nd");
    assert.doesNotMatch(rendered, /auth-code/);
    for (const line of `${rendered}\r\n${encoded}`.split("\r\n")) {
      assert.ok(line.length <= 998);
    }
  });

  it("folds a long subject and quotes a display name with spaces", () => {
    const rendered = renderEmailData({
      account: { ...account, from: { email: account.from.email, name: "Hello World" } },
      password: "auth-code",
      message: {
        to: [{ email: "recipient@example.com" }],
        subject: "a".repeat(990),
        text: "line",
      },
    });
    assert.match(rendered, /^From: "Hello World" <sender@example.com>\r\n/m);
    assert.equal(unfoldedHeader(rendered, "Subject"), "a".repeat(990));
    const exact = renderEmailData({
      account,
      password: "auth-code",
      message: {
        to: [{ email: "recipient@example.com" }],
        subject: `${"a".repeat(989)} end`,
        text: "line",
      },
    });
    assert.match(exact, /^Subject: a{989}\r\n end\r\n/m);
    assert.equal(unfoldedHeader(exact, "Subject"), `${"a".repeat(989)} end`);
    const encodedSubject = `${"a".repeat(44)}\u8be2${"b".repeat(10)}`;
    const encoded = renderEmailData({
      account: {
        ...account,
        from: { email: account.from.email, name: `${"a".repeat(44)}\u6c38` },
      },
      password: "auth-code",
      message: {
        to: [{ email: "recipient@example.com" }],
        subject: encodedSubject,
        text: "line",
      },
    });
    assert.equal(decodeEncodedWords(unfoldedHeader(encoded, "Subject")), encodedSubject);
    assert.equal(decodeEncodedWords(unfoldedHeader(encoded, "From").split(" <")[0] ?? ""), `${"a".repeat(44)}\u6c38`);
    const longest = renderEmailData({
      account,
      password: "auth-code",
      message: {
        to: [{ email: "recipient@example.com" }],
        subject: "a".repeat(998),
        text: "line",
      },
    });
    assert.equal(decodeEncodedWords(unfoldedHeader(longest, "Subject")), "a".repeat(998));
    for (const line of `${rendered}\r\n${exact}\r\n${encoded}\r\n${longest}`.split("\r\n")) {
      assert.ok(line.length <= 998);
    }
  });
});

describe("email smtp", () => {
  it("submits one message over a single dialogue", async () => {
    const dialogue = new Dialogue();
    const receipt = await deliver(dialogue, {
      account,
      password: "auth-code",
      message: {
        to: [
          { email: "recipient@example.com" },
          { email: "other@sitenera.com" },
        ],
        subject: "Hello",
        text: "Body",
      },
    });
    assert.match(receipt.id, /^<[0-9a-f-]+@example\.com>$/);
    assert.deepEqual(dialogue.commands.filter((line) => !line.startsWith("DATA")), [
      "EHLO example.com",
      "AUTH LOGIN",
      Buffer.from(account.username).toString("base64"),
      Buffer.from("auth-code").toString("base64"),
      "MAIL FROM:<sender@example.com>",
      "RCPT TO:<recipient@example.com>",
      "RCPT TO:<other@sitenera.com>",
      "QUIT",
    ]);
    assert.match(dialogue.data, /From: ExampleSender <sender@example.com>/);
    assert.equal(dialogue.closed, true);
  });

  it("stops when the server rejects authentication", async () => {
    const dialogue = new Dialogue({ rejectPassword: true });
    await assert.rejects(
      () => deliver(dialogue, {
        account,
        password: "auth-code",
        message: {
          to: [{ email: "recipient@example.com" }],
          subject: "Hello",
          text: "Body",
        },
      }),
      /SMTP 535 authentication failed during password/,
    );
    assert.equal(dialogue.closed, true);
  });

  it("keeps the receipt when the server closes after accepting the message", async () => {
    const dialogue = new Dialogue({ closeAfterAccept: true });
    const receipt = await deliver(dialogue, sampleMessage);
    assert.match(receipt.id, /^<[0-9a-f-]+@example\.com>$/);
    assert.equal(dialogue.commands.includes("QUIT"), false);
  });

  it("accepts a reply that is only the status code", async () => {
    const dialogue = new Dialogue({ bareReplies: true });
    const receipt = await deliver(dialogue, sampleMessage);
    assert.match(receipt.id, /^<[0-9a-f-]+@example\.com>$/);
  });

  it("keeps the receipt when the server accepts the message and then rejects QUIT", async () => {
    const dialogue = new Dialogue({ failQuit: true });
    const receipt = await deliver(dialogue, sampleMessage);
    assert.match(receipt.id, /^<[0-9a-f-]+@example\.com>$/);
  });

  it("reads replies that arrive in small chunks", async () => {
    const dialogue = new Dialogue();
    const receipt = await deliver(new SplitReads(dialogue), sampleMessage);
    assert.match(receipt.id, /^<[0-9a-f-]+@example\.com>$/);
    assert.equal(dialogue.closed, true);
  });
});

describe("email transport", () => {
  it("sends one message at a time on one app", async () => {
    let active = 0;
    let maxActive = 0;
    const transport = createEmailTransport(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      return { id: "<queued@sitenera.com>" };
    });
    await Promise.all([transport.send(sampleMessage), transport.send(sampleMessage)]);
    assert.equal(maxActive, 1);
  });

  it("continues the queue after a send fails", async () => {
    let calls = 0;
    const transport = createEmailTransport(async () => {
      calls += 1;
      if (calls === 1) throw new Error("SMTP down");
      return { id: "ok" };
    });
    await assert.rejects(() => transport.send(sampleMessage), /SMTP down/);
    assert.equal((await transport.send(sampleMessage)).id, "ok");
  });
});

describe("email capability", () => {
  it("reports a missing Workers email binding before reading config", async () => {
    const app = createAppContext({
      platform: { deployment: "workers", mode: "test" },
      configuration: { allowedOrigins: [] },
      capabilities: appCapabilities,
    });
    await assert.rejects(() => app.email(), /Cloudflare Email Sending is not configured/);
    const transport = await openEmail("container");
    assert.equal(typeof transport.send, "function");
  });

  it("sends inquiry notifications through the Workers binding without an SMTP account", async () => {
    const sent: unknown[] = [];
    const app = createAppContext({
      platform: {
        deployment: "workers",
        mode: "test",
        environment: {
          EMAIL_FROM: "website@notify.example.com",
          EMAIL: {
            async send(message: unknown) {
              sent.push(message);
              return { messageId: "cloudflare-message-id" };
            },
          },
        },
      },
      configuration: { allowedOrigins: [] },
      capabilities: appCapabilities,
    });
    const email = await app.email();
    const receipt = await email.send({
      purpose: emailPurposes.surveyAdmin,
      to: [{ email: "admin@example.com" }, { email: "sales@example.com", name: "Sales" }],
      subject: "\u6536\u5230\u8be2\u76d8",
      text: " New inquiry ",
      html: "<p>New inquiry</p>",
      replyTo: { email: "visitor@example.com" },
    });
    assert.deepEqual(receipt, { id: "cloudflare-message-id" });
    assert.deepEqual(sent, [{
      from: "website@notify.example.com",
      to: ["admin@example.com", { email: "sales@example.com", name: "Sales" }],
      subject: "\u6536\u5230\u8be2\u76d8",
      text: "New inquiry",
      html: "<p>New inquiry</p>",
      replyTo: "visitor@example.com",
    }]);
  });

  it("requires the authorization code and a private account", async () => {
    const missingPassword = accountApp(account);
    await assert.rejects(() => missingPassword.email(), /Invalid email account/);

    const missingAccount = accountApp(undefined);
    await assert.rejects(() => missingAccount.email(), /Email account is not configured/);

    const publicAccount = accountApp(account, "public");
    await assert.rejects(() => publicAccount.email(), /Email account must be private/);

    const invalidAccount = accountApp({ ...account, host: " " });
    await assert.rejects(() => invalidAccount.email(), /Invalid email account/);

    let current: unknown = storedAccount;
    const changing = accountApp(() => current);
    const loaded = await loadEmailSubmission(changing);
    assert.equal(loaded.account.from.email, account.from.email);
    assert.equal(loaded.password, storedAccount.password);
    current = {
      ...storedAccount,
      username: "next@sitenera.com",
      from: { email: "next@sitenera.com", name: "Next" },
    };
    assert.equal((await loadEmailSubmission(changing)).account.from.email, "next@sitenera.com");
    assert.equal((await loadEmailSubmission(changing)).password, storedAccount.password);
  });

  it("sends through the remote email capability and returns the remote error", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "sitenera-email-bridge-"));
    const databaseFile = join(tempDir, "default.sqlite");
    const setup = createServiceAppContext({
      environment: { DATABASE_FILE: databaseFile, APP_KEY: rootKey },
      deployment: "standalone",
      mode: "test",
    });
    const database = await setup.database();
    for (const statement of renderSqlSchema(applicationDatabaseSchema)
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)) {
      await database.prepare(statement).run();
    }
    await database.close?.();
    const bodies: string[] = [];
    try {
      const remoteHost: ServiceHost = {
        deployment: "standalone",
        mode: "test",
        environment: {
          APP_NAME: "sitenera-prod",
          OPS_KEY: rootKey,
          DATABASE_FILE: databaseFile,
        },
      };
      const bridgeFetch: typeof fetch = async (input, init) => {
        const req = new Request(input, init);
        bodies.push(await req.clone().text());
        return handleServiceRequest(req, remoteHost);
      };
      const app = createAppContext({
        platform: {
          deployment: "standalone",
          mode: "test",
          environment: {
            OPS_KEY: rootKey,
            SERVICE_REMOTE_PROXY: "true",
            REMOTE_SERVICE_ORIGIN: "https://prod.example.com",
            __REMOTE_BRIDGE_FETCH__: bridgeFetch,
          },
        },
        configuration: { allowedOrigins: ["https://prod.example.com"] },
        secrets: { opsKey: rootKey },
        capabilities: appCapabilities,
      });
      const email = await app.email();
      await assert.rejects(
        () => email.send({
          purpose: emailPurposes.adminTest,
          to: { email: "reader@example.com" },
          subject: "Hello",
          text: "Body",
        }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.message, "Email account is not configured");
          return true;
        },
      );
      assert.equal(bodies.length, 1);
      const body = JSON.parse(bodies[0] ?? "") as {
        capability: string;
        steps: Array<{ method: string; args: unknown[] }>;
      };
      assert.equal(body.capability, "email");
      assert.equal(body.steps[0]?.method, "send");
      assert.deepEqual(body.steps[0]?.args, [{
        purpose: emailPurposes.adminTest,
        to: { email: "reader@example.com" },
        subject: "Hello",
        text: "Body",
      }]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("email usage", () => {
  it("accumulates successful sends by purpose", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-email-usage-"));
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        CACHE_DIR: join(directory, "cache"),
        APP_KEY: rootKey,
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      for (const statement of renderSqlSchema(applicationDatabaseSchema)
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const runtime = await openServiceRuntime(adminApplication, app);
      await assert.rejects(
        () => runtime.call("GET admin.email.overview"),
        (error: unknown) => error instanceof ServiceFailure && error.status === 401,
      );
      const accountId = crypto.randomUUID();
      const now = new Date().toISOString();
      await database
        .prepare(
          "insert into admin_accounts (id, account, email, name, password_hash, status, last_login_at, created_at, updated_at) values (?, ?, null, ?, ?, 'active', null, ?, ?)",
        )
        .bind(accountId, "admin", "Admin", await (await app.crypto()).hashPassword("admin-password"), now, now)
        .run();
      const opened = await openSession(await app.auth(), adminRealm, database, {
        accountId,
        token: `rt-${crypto.randomUUID()}`,
        client: {
          deviceId: "device-admin",
          deviceName: null,
          clientType: "web",
          ipAddress: null,
          userAgent: null,
        },
      });
      const access = await issueAccess(await app.auth(), adminRealm, database, opened.sessionId);
      assert.ok(access);
      const headers = { authorization: `Bearer ${access.accessToken}` };
      const empty = await runtime.call("GET admin.email.overview", { headers });
      assert.equal(empty.result.type, "json");
      if (empty.result.type === "json") {
        assert.deepEqual(empty.result.data, {
          stats: { sends: 0, purposes: 0, lastSentAt: null },
          purposes: [],
        });
      }
      const usage = createEmailUsageStore(() => Promise.resolve(database));
      const email = createEmailService({
        async deliver() { return { id: "<counted@sitenera.com>" }; },
        usage,
      });
      await email.send({
        purpose: emailPurposes.challenge,
        to: { email: "person@example.com" },
        subject: "Code",
        text: "Hello",
      });
      await email.send({
        purpose: emailPurposes.challenge,
        to: { email: "person@example.com" },
        subject: "Code",
        text: "Hello",
      });
      await email.send({
        purpose: emailPurposes.surveyAdmin,
        to: { email: "person@example.com" },
        subject: "Notice",
        text: "Hello",
      });
      const listed = await runtime.call("GET admin.email.overview", { headers });
      assert.equal(listed.result.type, "json");
      if (listed.result.type === "json") {
        const data = listed.result.data as {
          stats: { sends: number; purposes: number; lastSentAt: string | null };
          purposes: Array<{ key: string; sends: number; updatedAt: string }>;
        };
        assert.equal(data.stats.sends, 3);
        assert.equal(data.stats.purposes, 2);
        assert.equal(typeof data.stats.lastSentAt, "string");
        assert.deepEqual(data.purposes.map((row) => ({ key: row.key, sends: row.sends })), [
          { key: emailPurposes.challenge, sends: 2 },
          { key: emailPurposes.surveyAdmin, sends: 1 },
        ]);
        assert.ok(data.purposes.some((row) => row.updatedAt === data.stats.lastSentAt));
        assert.ok(data.purposes.every((row) => data.stats.lastSentAt !== null && row.updatedAt <= data.stats.lastSentAt));
      }
      const stored = await database.prepare(
        "select created_at, updated_at, sends from email_send_usage where purpose_key = ?",
      ).bind(emailPurposes.challenge).first<{ created_at: string; updated_at: string; sends: number }>();
      assert.equal(stored?.sends, 2);
      assert.ok(stored && stored.created_at <= stored.updated_at);
      await usage.record(emailPurposes.memberPasswordReset, "2020-01-01T00:00:00.000Z");
      await usage.record(emailPurposes.memberPasswordReset, "2020-01-02T00:00:00.000Z");
      await usage.record(emailPurposes.memberPasswordReset, "2020-01-01T12:00:00.000Z");
      const preserved = await database.prepare(
        "select created_at, updated_at, sends from email_send_usage where purpose_key = ?",
      ).bind(emailPurposes.memberPasswordReset).first<{ created_at: string; updated_at: string; sends: number }>();
      assert.deepEqual(preserved, {
        created_at: "2020-01-01T00:00:00.000Z",
        updated_at: "2020-01-02T00:00:00.000Z",
        sends: 3,
      });
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("email admin", () => {
  it("stores a private smtp account through the admin routes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-email-admin-"));
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        CACHE_DIR: join(directory, "cache"),
        APP_KEY: rootKey,
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      for (const statement of renderSqlSchema(applicationDatabaseSchema)
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const runtime = await openServiceRuntime(adminApplication, app);
      await assert.rejects(
        () => runtime.call("GET admin.email.read"),
        (error: unknown) => error instanceof ServiceFailure && error.status === 401,
      );
      const accountId = crypto.randomUUID();
      const now = new Date().toISOString();
      await database
        .prepare(
          "insert into admin_accounts (id, account, email, name, password_hash, status, last_login_at, created_at, updated_at) values (?, ?, null, ?, ?, 'active', null, ?, ?)",
        )
        .bind(accountId, "admin", "Admin", await (await app.crypto()).hashPassword("admin-password"), now, now)
        .run();
      const opened = await openSession(await app.auth(), adminRealm, database, {
        accountId,
        token: `rt-${crypto.randomUUID()}`,
        client: {
          deviceId: "device-admin",
          deviceName: null,
          clientType: "web",
          ipAddress: null,
          userAgent: null,
        },
      });
      const access = await issueAccess(await app.auth(), adminRealm, database, opened.sessionId);
      assert.ok(access);
      const headers = { authorization: `Bearer ${access.accessToken}` };
      await assert.rejects(
        () => runtime.call("GET admin.email.read", { headers }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "email_not_found",
      );
      await assert.rejects(
        () => runtime.call("PATCH admin.email.update", {
          headers,
          body: { ...storedAccount, security: "starttls" },
        }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "invalid_input",
      );
      const created = await runtime.call("PATCH admin.email.update", {
        headers,
        body: { ...storedAccount, host: "SMTP.EXAMPLE.COM" },
      });
      assert.equal(created.result.type, "json");
      if (created.result.type === "json") {
        const data = created.result.data as { host: string; version: number; from: { email: string } };
        assert.equal(data.host, "smtp.example.com");
        assert.equal(data.version, 1);
        assert.equal(data.from.email, account.from.email);
      }
      const read = await runtime.call("GET admin.email.read", { headers });
      assert.equal(read.result.type, "json");
      if (read.result.type === "json") {
        const data = read.result.data as {
          host: string;
          port: number;
          security: string;
          username: string;
          password: string;
          visibility: string;
        };
        assert.equal(data.host, account.host);
        assert.equal(data.port, account.port);
        assert.equal(data.security, "tls");
        assert.equal(data.username, account.username);
        assert.equal(data.password, storedAccount.password);
        assert.equal(data.visibility, "private");
      }
      const stored = await (await app.config()).get("email.account");
      assert.equal(stored?.visibility, "private");
      assert.equal((await loadEmailSubmission(app)).password, storedAccount.password);
      assert.equal((await loadEmailSubmission(app)).account.from.email, account.from.email);
      await (await app.config()).set("email.account", { value: storedAccount, visibility: "public" }, "seed");
      const exposed = await runtime.call("GET admin.email.read", { headers });
      assert.equal(exposed.result.type, "json");
      if (exposed.result.type === "json") {
        assert.equal((exposed.result.data as { visibility: string }).visibility, "public");
      }
      const repaired = await runtime.call("PATCH admin.email.update", { headers, body: storedAccount });
      assert.equal(repaired.result.type, "json");
      if (repaired.result.type === "json") {
        assert.equal((repaired.result.data as { version: number }).version, 3);
      }
      assert.equal((await (await app.config()).get("email.account"))?.visibility, "private");
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("sends a test message through the saved account", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-email-test-"));
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        CACHE_DIR: join(directory, "cache"),
        APP_KEY: rootKey,
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      for (const statement of renderSqlSchema(applicationDatabaseSchema)
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const runtime = await openServiceRuntime(adminApplication, app);
      await assert.rejects(
        () => runtime.call("POST admin.email.test", {
          body: { to: "person@example.com", subject: "Hello", text: "Body" },
        }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 401,
      );
      const accountId = crypto.randomUUID();
      const now = new Date().toISOString();
      await database
        .prepare(
          "insert into admin_accounts (id, account, email, name, password_hash, status, last_login_at, created_at, updated_at) values (?, ?, null, ?, ?, 'active', null, ?, ?)",
        )
        .bind(accountId, "admin", "Admin", await (await app.crypto()).hashPassword("admin-password"), now, now)
        .run();
      const opened = await openSession(await app.auth(), adminRealm, database, {
        accountId,
        token: `rt-${crypto.randomUUID()}`,
        client: {
          deviceId: "device-admin",
          deviceName: null,
          clientType: "web",
          ipAddress: null,
          userAgent: null,
        },
      });
      const access = await issueAccess(await app.auth(), adminRealm, database, opened.sessionId);
      assert.ok(access);
      const headers = { authorization: `Bearer ${access.accessToken}` };
      const message = { to: "person@example.com", subject: "Hello", text: "Body" };
      await assert.rejects(
        () => runtime.call("POST admin.email.test", { headers, body: { ...message, to: "not-an-email" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "invalid_input",
      );
      await assert.rejects(
        () => runtime.call("POST admin.email.test", { headers, body: message }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "email_not_found",
      );
      await (await app.config()).set("email.account", { value: storedAccount, visibility: "public" }, "seed");
      await assert.rejects(
        () => runtime.call("POST admin.email.test", { headers, body: message }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 409 && error.code === "email_account_invalid",
      );
      await runtime.call("PATCH admin.email.update", {
        headers,
        body: { ...storedAccount, host: "127.0.0.1", port: 1 },
      });
      await assert.rejects(
        () => runtime.call("POST admin.email.test", { headers, body: message }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 502 && error.code === "email_send_failed",
      );
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reports a missing authorization code before opening a connection", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-email-password-"));
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        CACHE_DIR: join(directory, "cache"),
        APP_KEY: rootKey,
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      for (const statement of renderSqlSchema(applicationDatabaseSchema)
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const runtime = await openServiceRuntime(adminApplication, app);
      const accountId = crypto.randomUUID();
      const now = new Date().toISOString();
      await database
        .prepare(
          "insert into admin_accounts (id, account, email, name, password_hash, status, last_login_at, created_at, updated_at) values (?, ?, null, ?, ?, 'active', null, ?, ?)",
        )
        .bind(accountId, "admin", "Admin", await (await app.crypto()).hashPassword("admin-password"), now, now)
        .run();
      const opened = await openSession(await app.auth(), adminRealm, database, {
        accountId,
        token: `rt-${crypto.randomUUID()}`,
        client: {
          deviceId: "device-admin",
          deviceName: null,
          clientType: "web",
          ipAddress: null,
          userAgent: null,
        },
      });
      const access = await issueAccess(await app.auth(), adminRealm, database, opened.sessionId);
      assert.ok(access);
      await (await app.config()).set("email.account", { value: account, visibility: "private" }, "seed");
      const headers = { authorization: `Bearer ${access.accessToken}` };
      await assert.rejects(
        () => runtime.call("GET admin.email.read", { headers }),
        (error: unknown) => {
          if (!(error instanceof ServiceFailure) || error.status !== 409 || error.code !== "email_account_invalid") {
            return false;
          }
          const draft = (error.details as { draft?: { host?: string; port?: number; username?: string; password?: unknown; from?: { email?: string; name?: string } } } | undefined)?.draft;
          assert.equal(draft?.host, account.host);
          assert.equal(draft?.port, account.port);
          assert.equal(draft?.username, account.username);
          assert.equal(draft?.from?.email, account.from.email);
          assert.equal(draft?.from?.name, account.from.name);
          assert.equal(draft?.password, undefined);
          return true;
        },
      );
      await assert.rejects(
        () => runtime.call("POST admin.email.test", {
          headers,
          body: { to: "person@example.com", subject: "Hello", text: "Body" },
        }),
        (error: unknown) => error instanceof ServiceFailure
          && error.status === 409
          && error.code === "email_account_invalid",
      );
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

function recordingUsage(recorded: string[]): EmailUsageStore {
  return {
    async record(purpose) {
      recorded.push(purpose);
    },
    async list() {
      return emptyUsage();
    },
  };
}

function emptyUsage() {
  return {
    stats: { sends: 0, purposes: 0, lastSentAt: null },
    purposes: [],
  };
}

const sampleMessage: EmailSubmission = {
  account,
  password: "auth-code",
  message: {
    to: [{ email: "recipient@example.com" }],
    subject: "Hello",
    text: "Body",
  },
};

async function deliver(stream: SmtpStream, input: EmailSubmission) {
  try {
    return await deliverSmtp(stream, input);
  } finally {
    stream.close();
  }
}

function unfoldedHeader(rendered: string, name: string): string {
  const line = rendered.replaceAll(/\r\n(?=[ \t])/g, "").split("\r\n")
    .find((item) => item.startsWith(`${name}:`));
  if (!line) throw new Error(`Missing ${name} header`);
  return line.slice(name.length + 2);
}

function decodeBase64Body(rendered: string): string {
  const encoded = rendered.split("\r\n\r\n")[1]?.replaceAll("\r\n", "").replaceAll(/^\./gm, "");
  if (!encoded) throw new Error("Missing message body");
  const binary = atob(encoded);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function decodeEncodedWords(value: string): string {
  const bytes: number[] = [];
  for (const word of value.matchAll(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/gi)) {
    const binary = atob(word[1] ?? "");
    for (let index = 0; index < binary.length; index += 1) bytes.push(binary.charCodeAt(index));
  }
  return new TextDecoder().decode(Uint8Array.from(bytes));
}

function accountApp(
  value: unknown | (() => unknown),
  visibility: "private" | "public" = "private",
) {
  const email = appCapabilities.find((item) => item.name === "email");
  if (!email) throw new Error("email capability is not registered");
  return createAppContext({
    platform: { deployment: "standalone", mode: "test" },
    configuration: { allowedOrigins: [] },
    capabilities: [
      defineCapability("config", async () => ({
        async get(key: string) {
          const resolved = typeof value === "function" ? value() : value;
          if (resolved === undefined || key !== "email.account") return undefined;
          return {
            key,
            value: resolved,
            visibility,
            version: 1,
            updatedAt: "2026-01-01T00:00:00.000Z",
          };
        },
      })),
      email,
    ],
  });
}

class Dialogue implements SmtpStream {
  readonly commands: string[] = [];
  data = "";
  closed = false;
  private incoming = "";
  private outgoing: Uint8Array[] = [];
  private readers: Array<(chunk: Uint8Array | null) => void> = [];
  private collecting = false;
  private readonly options: Readonly<{
    rejectPassword?: boolean;
    failQuit?: boolean;
    closeAfterAccept?: boolean;
    bareReplies?: boolean;
  }>;

  constructor(options: Readonly<{
    rejectPassword?: boolean;
    failQuit?: boolean;
    closeAfterAccept?: boolean;
    bareReplies?: boolean;
  }> = {}) {
    this.options = options;
    this.enqueue("220 ready\r\n");
  }

  async read(): Promise<Uint8Array | null> {
    const queued = this.outgoing.shift();
    if (queued) return queued;
    if (this.closed) return null;
    return new Promise((resolve) => {
      this.readers.push(resolve);
    });
  }

  async write(data: string): Promise<void> {
    if (this.closed) return;
    this.incoming += data;
    this.drain();
  }

  close() {
    this.closed = true;
    const reader = this.readers.shift();
    reader?.(null);
  }

  private enqueue(text: string) {
    const bytes = new Uint8Array(Buffer.from(text));
    const reader = this.readers.shift();
    if (reader) reader(bytes);
    else this.outgoing.push(bytes);
  }

  private drain() {
    if (this.collecting) {
      const end = this.incoming.indexOf("\r\n.\r\n");
      if (end < 0) return;
      this.data = this.incoming.slice(0, end);
      this.incoming = this.incoming.slice(end + 5);
      this.collecting = false;
      this.enqueue(this.status(250, "accepted"));
      if (this.options.closeAfterAccept) this.close();
      this.drain();
      return;
    }
    while (true) {
      const newline = this.incoming.indexOf("\r\n");
      if (newline < 0) return;
      const line = this.incoming.slice(0, newline);
      this.incoming = this.incoming.slice(newline + 2);
      if (line !== "DATA") this.commands.push(line);
      this.reply(line);
    }
  }

  private reply(line: string) {
    if (line.startsWith("EHLO ")) {
      this.enqueue(`250-hello\r\n${this.status(250, "AUTH LOGIN")}`);
      return;
    }
    if (line === "AUTH LOGIN") {
      this.enqueue(this.status(334, "ready"));
      return;
    }
    if (line === Buffer.from(account.username).toString("base64")) {
      this.enqueue(this.status(334, "ready"));
      return;
    }
    if (line === Buffer.from("auth-code").toString("base64")) {
      this.enqueue(this.options.rejectPassword ? "535 authentication failed\r\n" : this.status(235, "ok"));
      return;
    }
    if (line.startsWith("MAIL FROM:")) {
      this.enqueue(this.status(250, "ok"));
      return;
    }
    if (line.startsWith("RCPT TO:")) {
      this.enqueue(this.status(250, "ok"));
      return;
    }
    if (line === "DATA") {
      this.collecting = true;
      this.enqueue(this.status(354, "go"));
      return;
    }
    if (line === "QUIT") {
      this.enqueue(this.options.failQuit ? "500 closing\r\n" : this.status(221, "bye"));
      return;
    }
    throw new Error(`Unexpected SMTP command: ${line}`);
  }

  private status(code: number, text: string) {
    return this.options.bareReplies ? `${code}\r\n` : `${code} ${text}\r\n`;
  }
}

class SplitReads implements SmtpStream {
  private pending = new Uint8Array(0);
  private readonly inner: SmtpStream;

  constructor(inner: SmtpStream) {
    this.inner = inner;
  }

  async read(): Promise<Uint8Array | null> {
    while (this.pending.length === 0) {
      const chunk = await this.inner.read();
      if (!chunk || chunk.byteLength === 0) return chunk;
      this.pending = Buffer.from(chunk);
    }
    const slice = this.pending.subarray(0, 3);
    this.pending = this.pending.subarray(3);
    return slice;
  }

  write(data: string) {
    return this.inner.write(data);
  }

  close() {
    this.inner.close();
  }
}
