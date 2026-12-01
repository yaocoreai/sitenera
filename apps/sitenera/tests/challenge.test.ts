import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createServiceGateway } from "@sitenera/service/gateway.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";
import type { EmailMessage } from "@service/common/email/contracts.ts";
import { createCryptoService } from "@service/common/crypto/service.ts";
import {
  consumePublicChallengeQuota,
  publicChallengeQuota,
  publicChallengeQuotaSubject,
} from "@service/common/challenge/quota.ts";
import {
  ChallengeInputError,
  ChallengeNotFoundError,
  ChallengeRateLimitError,
  ChallengeTicketError,
} from "@service/common/challenge/errors.ts";
import { challengeProviders } from "@service/common/challenge/providers.ts";
import { createChallengeService } from "@service/common/challenge/service.ts";
import { challengeTables } from "@service/common/challenge/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

const rootKey = "0123456789abcdef0123456789abcdef";

describe("challenge", () => {
  it("names its errors", () => {
    const cause = new Error("root");
    const input = new ChallengeInputError("Challenge failed", { cause });
    const missing = new ChallengeNotFoundError("Challenge is invalid", { cause });
    const ticket = new ChallengeTicketError("Challenge ticket is invalid", { cause });
    const limit = new ChallengeRateLimitError(3);
    assert.equal(input.name, "ChallengeInputError");
    assert.equal(input.cause, cause);
    assert.equal(missing.name, "ChallengeNotFoundError");
    assert.equal(missing.cause, cause);
    assert.equal(ticket.name, "ChallengeTicketError");
    assert.equal(ticket.cause, cause);
    assert.equal(limit.name, "ChallengeRateLimitError");
    assert.equal(limit.retryAfterSeconds, 3);
    assert.match(input.stack ?? "", /^ChallengeInputError: Challenge failed/);
  });

  it("issues a slider-only challenge and a slider challenge", async () => {
    const fixture = await openChallenge();
    try {
      const operationId = crypto.randomUUID();
      const issued = await fixture.challenge.issue({
        method: "slider-only",
        scene: "sign-in",
        operationId,
      });
      assert.equal(issued.method, "slider-only");
      if (issued.method !== "slider-only") return;
      assert.equal(issued.sliderOnly.minTrailPoints, 6);
      const repeated = await fixture.challenge.issue({
        method: "slider-only",
        scene: "sign-in",
        operationId,
      });
      assert.equal(repeated.challengeId, issued.challengeId);
      const refreshed = await fixture.challenge.refresh(
        issued.challengeId,
        "slider-only",
        crypto.randomUUID(),
        "client",
      );
      assert.equal(refreshed.method, "slider-only");
      assert.notEqual(refreshed.challengeId, issued.challengeId);
      const current = await fixture.challenge.issue({
        method: "slider-only",
        scene: "sign-in",
        operationId,
      });
      assert.equal(current.challengeId, refreshed.challengeId);
      const trail = [
        [0, 0],
        [10, 1],
        [30, 2],
        [60, 1],
        [100, 2],
        [140, 1],
      ] as const;
      await assert.rejects(
        () =>
          fixture.challenge.verify(issued.challengeId, {
            method: "slider-only",
            responseX: 140,
            duration: 800,
            trail,
          }),
        (error: unknown) => error instanceof ChallengeNotFoundError,
      );
      const ticket = await fixture.challenge.verify(refreshed.challengeId, {
        method: "slider-only",
        responseX: 140,
        duration: 800,
        trail,
      });
      assert.equal(ticket.verified, true);
      assert.match(ticket.ticket, /^vt-/);
      const pending = await fixture.challenge.readTicket(
        { scene: "sign-in", method: "slider-only" },
        ticket.ticket,
      );
      assert.equal(pending.challengeId, refreshed.challengeId);
      const consumed = await fixture.challenge.consumeTicket(
        { scene: "sign-in", method: "slider-only" },
        ticket.ticket,
      );
      assert.equal(consumed.challengeId, refreshed.challengeId);
      await assert.rejects(
        () => fixture.challenge.consumeTicket({ scene: "sign-in", method: "slider-only" }, ticket.ticket),
        (error: unknown) => error instanceof ChallengeTicketError,
      );

      const slider = await fixture.challenge.issue({
        method: "slider",
        scene: "sign-in",
        operationId: crypto.randomUUID(),
      });
      assert.equal(slider.method, "slider");
      if (slider.method !== "slider") return;
      assert.match(slider.slider.bgUrl, /^data:image\/png;base64,/);
      assert.match(slider.slider.puzzleUrl, /^data:image\/png;base64,/);
      const secret = await sliderSecret(fixture, slider.challengeId);
      const png = Uint8Array.from(atob(slider.slider.bgUrl.slice("data:image/png;base64,".length)), (character) => character.charCodeAt(0));
      assert.equal(png[0], 0x89);
      assert.equal(String.fromCharCode(png[1] ?? 0, png[2] ?? 0, png[3] ?? 0), "PNG");
      assert.equal(new TextDecoder("latin1").decode(png).includes(`M ${secret.solutionX}`), false);
      const sliderTicket = await fixture.challenge.verify(slider.challengeId, {
        method: "slider",
        responseX: secret.solutionX,
      });
      assert.equal(sliderTicket.method, "slider");
      await assert.rejects(
        () =>
          fixture.challenge.verify(slider.challengeId, {
            method: "slider",
            responseX: secret.solutionX + 40,
          }),
        (error: unknown) => error instanceof ChallengeInputError,
      );
    } finally {
      await fixture.close();
    }
  });

  it("sends an email code, verifies it, and keeps the plaintext out of the row", async () => {
    const fixture = await openChallenge();
    try {
      assert.deepEqual(fixture.challenge.describe().methods, ["slider-only", "slider", "email"]);
      const issued = await fixture.challenge.issue({
        method: "email",
        scene: "sign-in",
        operationId: crypto.randomUUID(),
        email: " User@Example.com ",
        clientKey: "client-1",
      });
      assert.equal(issued.method, "email");
      if (issued.method !== "email") return;
      assert.equal(issued.emailMasked, "u***@example.com");
      assert.equal(fixture.messages.length, 1);
      const message = fixture.messages[0];
      assert.equal(message?.subject, "Your verification code");
      const code = message?.text?.match(/\d{6}/)?.[0];
      assert.match(code ?? "", /^\d{6}$/);
      const row = await fixture.sqlite
        .prepare(
          "select subject_ciphertext,code_hash,sent_at from challenge_code where id=?",
        )
        .bind(issued.challengeId)
        .first<{ subject_ciphertext: string; code_hash: string; sent_at: string | null }>();
      assert.equal(row?.sent_at == null, false);
      assert.equal(row?.subject_ciphertext.includes("user@example.com"), false);
      assert.equal(row?.subject_ciphertext.includes(code ?? "000000"), false);
      assert.equal(
        await fixture.crypto.decrypt(row!.subject_ciphertext, "challenge.email-address"),
        "user@example.com",
      );
      const again = await fixture.challenge.issue({
        method: "email",
        scene: "sign-in",
        operationId: issued.challengeId,
        email: "user@example.com",
        clientKey: "client-1",
      });
      assert.equal(again.challengeId, issued.challengeId);
      assert.equal(fixture.messages.length, 1);

      const ticket = await fixture.challenge.verify(issued.challengeId, {
        method: "email",
        code: code!,
      });
      const consumed = await fixture.challenge.consumeTicket(
        { scene: "sign-in", method: "email", subject: "USER@example.com" },
        ticket.ticket,
      );
      assert.equal(consumed.method, "email");
      await assert.rejects(
        () =>
          fixture.challenge.consumeTicket(
            { scene: "sign-in", method: "email", subject: "other@example.com" },
            ticket.ticket,
          ),
        (error: unknown) => error instanceof ChallengeTicketError,
      );
    } finally {
      await fixture.close();
    }
  });

  it("rejects an email address the mailer cannot send", async () => {
    const fixture = await openChallenge();
    try {
      await assert.rejects(
        () => fixture.challenge.issue({
          method: "email",
          scene: "sign-in",
          operationId: crypto.randomUUID(),
          email: "bad>@example.com",
          clientKey: "client-1",
        }),
        (error: unknown) => error instanceof ChallengeInputError,
      );
      assert.equal(fixture.messages.length, 0);
    } finally {
      await fixture.close();
    }
  });

  it("uses the challenge email template and falls back when it is invalid", async () => {
    const fixture = await openChallenge();
    try {
      fixture.templates.set("challenge.email.template", {
        subject: "\u9a8c\u8bc1\u7801 {{code}}",
        text: "\u9a8c\u8bc1\u7801 {{code}}\uff0c{{expiresInMinutes}} \u5206\u949f\u5185\u6709\u6548",
        html: "<p>{{code}}</p>",
      });
      await fixture.challenge.issue({
        method: "email",
        scene: "sign-in",
        operationId: crypto.randomUUID(),
        email: "user@example.com",
        clientKey: "client-1",
      });
      assert.match(fixture.messages.at(-1)?.subject ?? "", /^\u9a8c\u8bc1\u7801 \d{6}$/);
      fixture.templates.set("challenge.email.template", { text: "missing" });
      await fixture.challenge.issue({
        method: "email",
        scene: "reset",
        operationId: crypto.randomUUID(),
        email: "user@example.com",
        clientKey: "client-1",
      });
      assert.equal(fixture.messages.at(-1)?.subject, "Your verification code");
      fixture.templates.set("challenge.email.template", {
        subject: "   ",
        text: "\u9a8c\u8bc1\u7801 {{code}}",
        html: "<p>{{code}}</p>",
      });
      await fixture.challenge.issue({
        method: "email",
        scene: "confirm",
        operationId: crypto.randomUUID(),
        email: "user@example.com",
        clientKey: "client-1",
      });
      assert.equal(fixture.messages.at(-1)?.subject, "Your verification code");
      assert.match(fixture.messages.at(-1)?.text ?? "", /Your verification code is \d{6}/);
    } finally {
      await fixture.close();
    }
  });

  it("tells the recipient how long a delayed code still has", async () => {
    const fixture = await openChallenge();
    try {
      const operationId = crypto.randomUUID();
      const issued = await fixture.challenge.issue({
        method: "email",
        scene: "sign-in",
        operationId,
        email: "user@example.com",
        clientKey: "client-1",
      });
      assert.match(fixture.messages[0]?.text ?? "", /5 minutes/);
      const expiresAt = new Date(Date.now() + 90_000).toISOString();
      await fixture.sqlite
        .prepare("update challenge_code set sent_at=null, expires_at=? where id=?")
        .bind(expiresAt, issued.challengeId)
        .run();
      await fixture.challenge.issue({
        method: "email",
        scene: "sign-in",
        operationId,
        email: "user@example.com",
        clientKey: "client-1",
      });
      assert.match(fixture.messages[1]?.text ?? "", /in 2 minutes/);
      assert.match(fixture.messages[1]?.html ?? "", /in 2 minutes/);
    } finally {
      await fixture.close();
    }
  });

  it("reissues an email challenge that expired before it was sent", async () => {
    const fixture = await openChallenge();
    try {
      const operationId = crypto.randomUUID();
      const issued = await fixture.challenge.issue({
        method: "email",
        scene: "sign-in",
        operationId,
        email: "user@example.com",
        clientKey: "client-1",
      });
      assert.equal(fixture.messages.length, 1);
      await fixture.sqlite
        .prepare("update challenge_code set sent_at=null, expires_at=? where id=?")
        .bind("2020-01-01T00:00:00.000Z", issued.challengeId)
        .run();
      const retried = await fixture.challenge.issue({
        method: "email",
        scene: "sign-in",
        operationId,
        email: "user@example.com",
        clientKey: "client-1",
      });
      assert.equal(retried.challengeId, issued.challengeId);
      assert.equal(fixture.messages.length, 2);
      const row = await fixture.sqlite
        .prepare("select sent_at, expires_at from challenge_code where id=?")
        .bind(retried.challengeId)
        .first<{ sent_at: string | null; expires_at: string }>();
      assert.equal(row?.sent_at == null, false);
      assert.ok(Date.parse(row?.expires_at ?? "") > Date.now());
    } finally {
      await fixture.close();
    }
  });

  it("drops a failed send and still blocks a second send inside the cooldown", async () => {
    const fixture = await openChallenge();
    try {
      fixture.failures = 1;
      await assert.rejects(
        () =>
          fixture.challenge.issue({
            method: "email",
            scene: "sign-in",
            operationId: crypto.randomUUID(),
            email: "user@example.com",
            clientKey: "client-1",
          }),
        /smtp down/,
      );
      assert.equal(fixture.messages.length, 0);
      assert.deepEqual(await fixture.sqlite.prepare("select count(*) as total from challenge_code").first(), {
        total: 0,
      });
      const issued = await fixture.challenge.issue({
        method: "email",
        scene: "sign-in",
        operationId: crypto.randomUUID(),
        email: "user@example.com",
        clientKey: "client-1",
      });
      assert.equal(fixture.messages.length, 1);
      await assert.rejects(
        () =>
          fixture.challenge.issue({
            method: "email",
            scene: "sign-in",
            operationId: crypto.randomUUID(),
            email: "user@example.com",
            clientKey: "client-2",
          }),
        (error: unknown) => error instanceof ChallengeRateLimitError,
      );
      await releaseCooldown(fixture, issued.challengeId);
      fixture.failures = 1;
      await assert.rejects(
        () =>
          fixture.challenge.refresh(issued.challengeId, "email", crypto.randomUUID(), "client-1"),
        /smtp down/,
      );
      const pending = await fixture.sqlite
        .prepare("select status,replacement_id,sent_at from challenge_code where id=?")
        .bind(issued.challengeId)
        .first<{ status: string; replacement_id: string | null; sent_at: string | null }>();
      assert.equal(pending?.status, "pending");
      assert.equal(pending?.replacement_id, null);
      assert.equal(pending?.sent_at == null, false);
      const refreshed = await fixture.challenge.refresh(
        issued.challengeId,
        "email",
        crypto.randomUUID(),
        "client-1",
      );
      assert.notEqual(refreshed.challengeId, issued.challengeId);
      assert.equal(fixture.messages.length, 2);
      const previous = await fixture.sqlite
        .prepare("select status from challenge_code where id=?")
        .bind(issued.challengeId)
        .first<{ status: string }>();
      assert.equal(previous?.status, "superseded");
      const previousCode = fixture.messages[0]?.text?.match(/\d{6}/)?.[0] ?? "";
      const nextCode = fixture.messages[1]?.text?.match(/\d{6}/)?.[0] ?? "";
      await assert.rejects(
        () => fixture.challenge.verify(issued.challengeId, { method: "email", code: previousCode }),
        (error: unknown) => error instanceof ChallengeInputError,
      );
      const ticket = await fixture.challenge.verify(refreshed.challengeId, {
        method: "email",
        code: nextCode,
      });
      assert.equal(ticket.scene, "sign-in");
    } finally {
      await fixture.close();
    }
  });

  it("rejects an undeliverable address and locks the code after five misses", async () => {
    const fixture = await openChallenge();
    try {
      await assert.rejects(
        () =>
          fixture.challenge.issue({
            method: "email",
            scene: "sign-in",
            operationId: crypto.randomUUID(),
            email: "user@-bad.com",
            clientKey: "client-1",
          }),
        (error: unknown) => error instanceof ChallengeInputError,
      );
      assert.equal(fixture.messages.length, 0);
      assert.deepEqual(await fixture.sqlite.prepare("select count(*) as total from challenge_code").first(), {
        total: 0,
      });

      const issued = await fixture.challenge.issue({
        method: "email",
        scene: "sign-in",
        operationId: crypto.randomUUID(),
        email: "user@example.com",
        clientKey: "client-1",
      });
      const code = fixture.messages[0]?.text?.match(/\d{6}/)?.[0] ?? "";
      const wrong = code === "000000" ? "111111" : "000000";
      await fixture.sqlite
        .prepare("update challenge_code set sent_at=null where id=?")
        .bind(issued.challengeId)
        .run();
      await assert.rejects(
        () => fixture.challenge.verify(issued.challengeId, { method: "email", code }),
        (error: unknown) => error instanceof ChallengeInputError,
      );
      await fixture.sqlite
        .prepare("update challenge_code set sent_at=? where id=?")
        .bind(new Date().toISOString(), issued.challengeId)
        .run();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await assert.rejects(
          () => fixture.challenge.verify(issued.challengeId, { method: "email", code: wrong }),
          (error: unknown) => error instanceof ChallengeInputError,
        );
      }
      const locked = await fixture.sqlite
        .prepare("select status, attempt_count from challenge_code where id=?")
        .bind(issued.challengeId)
        .first<{ status: string; attempt_count: number }>();
      assert.equal(locked?.status, "locked");
      assert.equal(locked?.attempt_count, 5);
      await assert.rejects(
        () => fixture.challenge.verify(issued.challengeId, { method: "email", code }),
        (error: unknown) => error instanceof ChallengeInputError,
      );
    } finally {
      await fixture.close();
    }
  });

  it("replaces an expired unsent refresh without retiring the original first", async () => {
    const fixture = await openChallenge();
    try {
      const issued = await fixture.challenge.issue({
        method: "email",
        scene: "sign-in",
        operationId: crypto.randomUUID(),
        email: "user@example.com",
        clientKey: "client-1",
      });
      await releaseCooldown(fixture, issued.challengeId);
      const deadId = crypto.randomUUID();
      const refreshOperation = crypto.randomUUID();
      const past = "2020-01-01T00:00:00.000Z";
      await fixture.sqlite
        .prepare(
          "insert into challenge_code (id,operation_id,scene,method,subject_hash,subject_ciphertext,code_hash,status,attempt_count,replacement_id,expires_at,retry_at,created_at,sent_at,consumed_at) values (?,?,?,?,?,?,?,'pending',0,null,?,?,?,null,null)",
        )
        .bind(deadId, refreshOperation, "sign-in", "email", "hash", "cipher", "code", past, past, past)
        .run();
      await fixture.sqlite
        .prepare("update challenge_code set replacement_id=? where id=?")
        .bind(deadId, issued.challengeId)
        .run();
      const refreshed = await fixture.challenge.refresh(
        issued.challengeId,
        "email",
        refreshOperation,
        "client-1",
      );
      assert.notEqual(refreshed.challengeId, issued.challengeId);
      assert.equal(fixture.messages.length, 2);
      const previous = await fixture.sqlite
        .prepare("select status from challenge_code where id=?")
        .bind(issued.challengeId)
        .first<{ status: string }>();
      assert.equal(previous?.status, "superseded");
      assert.equal(
        await fixture.sqlite.prepare("select id from challenge_code where id=?").bind(deadId).first(),
        null,
      );
    } finally {
      await fixture.close();
    }
  });

  it("trims a scene before applying the length limit and rejects an oversized trail", async () => {
    const fixture = await openChallenge();
    try {
      const scene = `${"s".repeat(128)} `;
      const operationId = crypto.randomUUID();
      const issued = await fixture.challenge.issue({
        method: "email",
        scene,
        operationId,
        email: "user@example.com",
        clientKey: "client-1",
      });
      assert.equal(issued.scene, "s".repeat(128));
      const code = fixture.messages.at(-1)?.text?.match(/\d{6}/)?.[0] ?? "";
      const ticket = await fixture.challenge.verify(issued.challengeId, { method: "email", code });
      const consumed = await fixture.challenge.consumeTicket(
        { scene, method: "email", subject: "user@example.com" },
        ticket.ticket,
      );
      assert.equal(consumed.scene, "s".repeat(128));
      await assert.rejects(
        () =>
          fixture.challenge.issue({
            method: "email",
            scene: "sign-in",
            operationId: crypto.randomUUID(),
            email: "user@example.com",
            clientKey: 1 as unknown as string,
          }),
        (error: unknown) => error instanceof ChallengeInputError,
      );

      const slider = await fixture.challenge.issue({
        method: "slider-only",
        scene,
        operationId: crypto.randomUUID(),
      });
      assert.equal(slider.scene, "s".repeat(128));
      const trail = Array.from({ length: 3_000 }, (_, index) => [index, 0] as const);
      await assert.rejects(
        () =>
          fixture.challenge.verify(slider.challengeId, {
            method: "slider-only",
            responseX: 3_000,
            duration: 800,
            trail,
          }),
        (error: unknown) => error instanceof ChallengeInputError,
      );
      const row = await fixture.sqlite
        .prepare("select attempt_count from challenge_slider where id=?")
        .bind(slider.challengeId)
        .first<{ attempt_count: number }>();
      assert.equal(row?.attempt_count, 1);
    } finally {
      await fixture.close();
    }
  });

  it("paints the slider as a bitmap and does not copy configured image sources", async () => {
    const fixture = await openChallenge();
    try {
      const source = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>";
      fixture.templates.set("challenge.slider.images", [
        "javascript:alert(1).svg",
        "https://assets.example/photo.png",
        source,
      ].join("\n"));
      const slider = await fixture.challenge.issue({
        method: "slider",
        scene: "sign-in",
        operationId: crypto.randomUUID(),
      });
      assert.equal(slider.method, "slider");
      if (slider.method !== "slider") return;
      assert.match(slider.slider.bgUrl, /^data:image\/png;base64,/);
      assert.equal(slider.slider.bgUrl.includes("javascript:"), false);
      assert.equal(slider.slider.bgUrl.includes("photo.png"), false);
      assert.equal(slider.slider.bgUrl.includes(source), false);
      assert.equal(slider.slider.puzzleUrl.includes(source), false);
    } finally {
      await fixture.close();
    }
  });

  it("opens slider challenges without an smtp password", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-challenge-app-"));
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
    try {
      const database = await app.database();
      for (const statement of renderSqlSchema(applicationDatabaseSchema)
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const challenge = await app.challenge();
      assert.equal(await app.challenge(), challenge);
      const issued = await challenge.issue({
        method: "slider-only",
        scene: "sign-in",
        operationId: crypto.randomUUID(),
      });
      assert.equal(issued.method, "slider-only");
      await assert.rejects(
        () =>
          challenge.issue({
            method: "email",
            scene: "sign-in",
            operationId: crypto.randomUUID(),
            email: "user@example.com",
            clientKey: "client-1",
          }),
        /Email account is not configured/,
      );
      assert.deepEqual(await database.prepare("select count(*) as total from challenge_code").first(), {
        total: 0,
      });
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("counts public issue requests in a window", async () => {
    const cache = memoryCache();
    const subject = publicChallengeQuotaSubject("203.0.113.8");
    for (let count = 0; count < publicChallengeQuota.issue; count += 1) {
      await consumePublicChallengeQuota(cache, "issue", subject);
    }
    await assert.rejects(
      () => consumePublicChallengeQuota(cache, "issue", subject),
      (error: unknown) => error instanceof ChallengeRateLimitError && error.retryAfterSeconds >= 1,
    );
    await consumePublicChallengeQuota(cache, "issue", publicChallengeQuotaSubject("203.0.113.9"));
    await consumePublicChallengeQuota(cache, "refresh", subject);
  });

  it("issues and refreshes only public scenes over HTTP", async () => {
    const fixture = await openChallengeApp();
    try {
      const headers = {
        "user-agent": "sitenera-test",
        "x-forwarded-for": "203.0.113.8",
      };
      const operationId = crypto.randomUUID();
      const issued = await fixture.runtime.call("POST public.challenge.issue", {
        headers,
        body: { scene: "admin-login", method: "slider-only", operationId },
      });
      assert.equal(issued.result.type, "json");
      if (issued.result.type !== "json") return;
      const issuedBody = issued.result.data as { challengeId: string; scene: string; method: string };
      assert.equal(issuedBody.scene, "admin-login");
      assert.equal(issuedBody.method, "slider-only");
      const repeated = await fixture.runtime.call("POST public.challenge.issue", {
        headers,
        body: { scene: "admin-login", method: "slider-only", operationId },
      });
      assert.equal(repeated.result.type, "json");
      if (repeated.result.type !== "json") return;
      assert.equal(
        (repeated.result.data as { challengeId: string }).challengeId,
        issuedBody.challengeId,
      );
      const refreshed = await fixture.runtime.call("POST public.challenge.refresh", {
        headers,
        body: {
          challengeId: issuedBody.challengeId,
          method: "slider-only",
          operationId: crypto.randomUUID(),
        },
      });
      assert.equal(refreshed.result.type, "json");
      if (refreshed.result.type !== "json") return;
      const refreshedBody = refreshed.result.data as { challengeId: string; scene: string };
      assert.equal(refreshedBody.scene, "admin-login");
      assert.notEqual(refreshedBody.challengeId, issuedBody.challengeId);

      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.issue", {
          headers,
          body: { scene: "sign-in", method: "slider-only", operationId: crypto.randomUUID() },
        }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "invalid_input",
      );
      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.issue", {
          headers,
          body: {
            scene: "admin-login",
            method: "slider",
            operationId: crypto.randomUUID(),
            clientKey: "client-supplied",
          },
        }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "invalid_input",
      );
      const sliderIssued = await fixture.runtime.call("POST public.challenge.issue", {
        headers,
        body: { scene: "admin-login", method: "slider", operationId: crypto.randomUUID() },
      });
      assert.equal(sliderIssued.result.type, "json");
      if (sliderIssued.result.type !== "json") return;
      const sliderBody = sliderIssued.result.data as { challengeId: string };
      const secret = await routeSliderSecret(fixture, sliderBody.challengeId);
      const verified = await fixture.runtime.call("POST public.challenge.verify", {
        headers,
        body: { challengeId: sliderBody.challengeId, method: "slider", responseX: secret.solutionX },
      });
      assert.equal(verified.result.type, "json");
      if (verified.result.type !== "json") return;
      assert.match((verified.result.data as { ticket: string }).ticket, /^vt-/);
      const missed = await fixture.runtime.call("POST public.challenge.issue", {
        headers,
        body: { scene: "admin-login", method: "slider", operationId: crypto.randomUUID() },
      });
      assert.equal(missed.result.type, "json");
      if (missed.result.type !== "json") return;
      const missedBody = missed.result.data as { challengeId: string };
      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.verify", {
          headers,
          body: { challengeId: missedBody.challengeId, method: "slider", responseX: -1 },
        }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "challenge_invalid",
      );
      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.verify", {
          body: { challengeId: issuedBody.challengeId },
        }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "invalid_input",
      );
      await assert.rejects(
        () => fixture.runtime.call("GET public.challenge.issue"),
        (error: unknown) => error instanceof ServiceFailure && error.status === 405 && error.code === "method_not_allowed",
      );

      const privateOperationId = crypto.randomUUID();
      const privateChallenge = await (await fixture.app.challenge()).issue({
        method: "slider-only",
        scene: "sign-in",
        operationId: privateOperationId,
      });
      const before = await fixture.database
        .prepare("select count(*) as total from challenge_slider")
        .first<{ total: number }>();
      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.refresh", {
          headers,
          body: {
            challengeId: privateChallenge.challengeId,
            method: "slider-only",
            operationId: crypto.randomUUID(),
          },
        }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "challenge_not_found",
      );
      const after = await fixture.database
        .prepare("select count(*) as total from challenge_slider")
        .first<{ total: number }>();
      assert.equal(after?.total, before?.total);
      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.verify", {
          headers,
          body: { challengeId: privateChallenge.challengeId, method: "slider-only", responseX: 140 },
        }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "challenge_not_found",
      );
      const row = await fixture.database
        .prepare("select status,attempt_count from challenge_slider where id=?")
        .bind(privateChallenge.challengeId)
        .first<{ status: string; attempt_count: number }>();
      assert.equal(row?.status, "pending");
      assert.equal(row?.attempt_count, 0);

      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.issue", {
          headers,
          body: {
            scene: "admin-login",
            method: "email",
            operationId: crypto.randomUUID(),
            email: "user@example.com",
          },
        }),
        (error: unknown) =>
          error instanceof ServiceFailure
          && error.status === 500
          && error.code === "internal_error"
          && error.message === "Internal server error",
      );

      const limitedHeaders = {
        "user-agent": "sitenera-other",
        "x-forwarded-for": "203.0.113.10",
      };
      const cache = await fixture.app.cache();
      const subject = publicChallengeQuotaSubject("203.0.113.10");
      for (let count = 0; count < publicChallengeQuota.refresh; count += 1) {
        await consumePublicChallengeQuota(cache, "refresh", subject);
      }
      const limited = fixture.runtime.call("POST public.challenge.refresh", {
        headers: limitedHeaders,
        body: {
          challengeId: refreshedBody.challengeId,
          method: "slider-only",
          operationId: crypto.randomUUID(),
        },
      });
      await assert.rejects(
        limited,
        (error: unknown) =>
          error instanceof ServiceFailure
          && error.status === 429
          && error.code === "challenge_rate_limited"
          && error.headers?.get("retry-after") !== null,
      );

      const httpIssued = await fixture.gateway(new Request("http://service.example/public/challenge/issue", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "sitenera-test",
          "x-forwarded-for": "203.0.113.9",
        },
        body: JSON.stringify({
          scene: "admin-login",
          method: "slider",
          operationId: crypto.randomUUID(),
        }),
      }));
      assert.equal(httpIssued.status, 200);
      const httpBody = await httpIssued.json() as { data: { method: string; scene: string } };
      assert.equal(httpBody.data.method, "slider");
      assert.equal(httpBody.data.scene, "admin-login");
    } finally {
      await fixture.close();
    }
  });

  it("does not let a client forwarding header choose the challenge quota", async () => {
    const fixture = await openChallengeApp({ trustProxy: false });
    try {
      const cache = await fixture.app.cache();
      const subject = publicChallengeQuotaSubject(undefined);
      for (let count = 0; count < publicChallengeQuota.issue; count += 1) {
        await consumePublicChallengeQuota(cache, "issue", subject);
      }
      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.issue", {
          headers: {
            "user-agent": "sitenera-test",
            "x-forwarded-for": "198.51.100.8, 203.0.113.50",
            "cf-connecting-ip": "203.0.113.77",
            "x-real-ip": "203.0.113.88",
          },
          body: {
            scene: "admin-login",
            method: "slider-only",
            operationId: crypto.randomUUID(),
          },
        }),
        (error: unknown) =>
          error instanceof ServiceFailure
          && error.status === 429
          && error.code === "challenge_rate_limited",
      );
    } finally {
      await fixture.close();
    }
  });

  it("fails a public issue when APP_KEY is missing and does not spend the quota", async () => {
    const fixture = await openChallengeApp({ appKey: undefined });
    try {
      const headers = {
        "user-agent": "sitenera-test",
        "x-forwarded-for": "203.0.113.40",
      };
      const body = {
        scene: "admin-login",
        method: "slider-only",
        operationId: crypto.randomUUID(),
      };
      await assert.rejects(
        () => fixture.runtime.call("POST public.challenge.issue", { headers, body }),
        (error: unknown) =>
          error instanceof ServiceFailure
          && error.status === 500
          && error.code === "internal_error"
          && error.message === "Internal server error",
      );
      const cache = await fixture.app.cache();
      const subject = publicChallengeQuotaSubject("203.0.113.40");
      for (let count = 0; count < publicChallengeQuota.issue; count += 1) {
        await consumePublicChallengeQuota(cache, "issue", subject);
      }
      await assert.rejects(
        () => consumePublicChallengeQuota(cache, "issue", subject),
        (error: unknown) => error instanceof ChallengeRateLimitError,
      );
    } finally {
      await fixture.close();
    }
  });
});

const challengeApplication = defineServiceApplication({ modules: appRouteModules });

async function openChallengeApp(options?: { appKey?: string; trustProxy?: boolean }) {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-challenge-route-"));
  const app = createServiceAppContext({
    environment: {
      NODE_ENV: "test",
      DATABASE_FILE: join(directory, "default.sqlite"),
      ...(options && "appKey" in options ? {} : { APP_KEY: rootKey }),
      ...(options?.appKey ? { APP_KEY: options.appKey } : {}),
      ...(options?.trustProxy === false ? {} : { TRUST_PROXY: "true" }),
      CACHE_DIR: join(directory, "cache"),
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
  const runtime = await openServiceRuntime(challengeApplication, app);
  return {
    app,
    database,
    runtime,
    gateway: createServiceGateway(runtime),
    async close() {
      await database.close?.();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

function memoryCache(): Cache {
  const store = new Map<string, string>();
  return {
    async get(key) {
      return store.get(key) ?? null;
    },
    async put(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
    async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
    async list() {
      return [...store.keys()].sort();
    },
  };
}

async function openChallenge() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-challenge-"));
  const Sqlite = await loadSqliteConstructor();
  const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
  sqlite.execute(renderSqlSchema(challengeTables));
  const messages: EmailMessage[] = [];
  const templates = new Map<string, unknown>();
  const state = { failures: 0 };
  const cryptoService = createCryptoService({ appKey: rootKey });
  const challenge = createChallengeService({
    dependencies: {
      database: sqlite,
      crypto: cryptoService,
      config: {
        async get(key: string) {
          const value = templates.get(key);
          if (value === undefined) return undefined;
          return {
            key,
            value,
            visibility: "private",
            version: 1,
            updatedAt: new Date().toISOString(),
          };
        },
      } as Config,
      async email() {
        return {
          async send(message: EmailMessage) {
            if (state.failures > 0) {
              state.failures -= 1;
              throw new Error("smtp down");
            }
            messages.push(message);
            return { id: "message-id" };
          },
        };
      },
    },
    providers: challengeProviders,
  });
  return {
    challenge,
    crypto: cryptoService,
    messages,
    sqlite,
    templates,
    get failures() {
      return state.failures;
    },
    set failures(value: number) {
      state.failures = value;
    },
    async close() {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function routeSliderSecret(
  fixture: Awaited<ReturnType<typeof openChallengeApp>>,
  challengeId: string,
) {
  const row = await fixture.database
    .prepare("select payload_ciphertext from challenge_slider where id=?")
    .bind(challengeId)
    .first<{ payload_ciphertext: string }>();
  const payload = JSON.parse(
    await (await fixture.app.crypto()).decrypt(row!.payload_ciphertext, "challenge.slider"),
  ) as { slider: { solutionX: number } };
  return payload.slider;
}

async function sliderSecret(
  fixture: Awaited<ReturnType<typeof openChallenge>>,
  challengeId: string,
) {
  const row = await fixture.sqlite
    .prepare("select payload_ciphertext from challenge_slider where id=?")
    .bind(challengeId)
    .first<{ payload_ciphertext: string }>();
  const payload = JSON.parse(
    await fixture.crypto.decrypt(row!.payload_ciphertext, "challenge.slider"),
  ) as { slider: { solutionX: number } };
  return payload.slider;
}

async function releaseCooldown(fixture: Awaited<ReturnType<typeof openChallenge>>, challengeId: string) {
  const past = new Date(0).toISOString();
  await fixture.sqlite.prepare("update challenge_code set retry_at=? where id=?").bind(past, challengeId).run();
  await fixture.sqlite.prepare("update challenge_code_cooldown set retry_at=?").bind(past).run();
}