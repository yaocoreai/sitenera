import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { isDatabaseConstraintError } from "../database/error.ts";
import type {
  ChallengeDependencies,
  ChallengeIssueInput,
  ChallengeProvider,
  ChallengeResult,
  ChallengeVerifyInput,
  CodeChallengeMethod,
} from "./contracts.ts";
import {
  ChallengeInputError,
  ChallengeNotFoundError,
  ChallengeRateLimitError,
} from "./errors.ts";
import { boundedScene, boundedText, deterministicUuid, uuid } from "./text.ts";
import {
  challengeSubjectHash,
  prepareChallengeTicket,
  readChallengeTicket,
} from "./ticket.ts";

type CodeIdentity = Readonly<{
  scene: string;
  subject: string;
  subjectHash: string;
  subjectMasked: string;
}>;

type CodeChallengeRow = Readonly<{
  id: string;
  operation_id: string | null;
  scene: string;
  method: string;
  subject_hash: string;
  subject_ciphertext: string;
  code_hash: string;
  status: string;
  attempt_count: number;
  replacement_id: string | null;
  expires_at: string;
  retry_at: string;
  created_at: string;
  sent_at: string | null;
}>;

export type CodeChallengeContext = Readonly<{
  challengeId: string;
  scene: string;
  subject: string;
  code: string;
  expiresInMinutes: number;
  expiresAt: string;
}>;

export type CodeChallengeProviderDefinition = Readonly<{
  method: CodeChallengeMethod;
  resolveIssue(input: ChallengeIssueInput): Readonly<{
    scene: string;
    subject: string;
    clientKey: string;
  }>;
  normalizeSubject(subject: string): string;
  maskSubject(subject: string): string;
  subjectProtectionPurpose: string;
  deliver(input: CodeChallengeContext): Promise<void>;
  challengeResult(input: Readonly<{
    challengeId: string;
    scene: string;
    method: CodeChallengeMethod;
    expiresAt: string;
    retryAfterSeconds: number;
    subjectMasked: string;
  }>): ChallengeResult;
  challengeTtlMs?: number;
  resendCooldownMs?: number;
  maxAttempts?: number;
}>;

const codeColumns =
  "id,operation_id,scene,method,subject_hash,subject_ciphertext,code_hash,status,attempt_count,replacement_id,expires_at,retry_at,created_at,sent_at";

export function createCodeChallengeProvider(
  dependencies: ChallengeDependencies,
  definition: CodeChallengeProviderDefinition,
): ChallengeProvider {
  const challengeTtlMs = positiveInteger(definition.challengeTtlMs ?? 5 * 60_000, "challengeTtlMs");
  const resendCooldownMs = positiveInteger(definition.resendCooldownMs ?? 120_000, "resendCooldownMs");
  const maxAttempts = positiveInteger(definition.maxAttempts ?? 5, "maxAttempts");
  if (maxAttempts > 5) throw new TypeError("Code challenge maxAttempts cannot exceed 5");
  const provider: ChallengeProvider = {
    method: definition.method,
    normalizeSubject: definition.normalizeSubject,
    async issue(input) {
      const resolved = definition.resolveIssue(input);
      const operationId = uuid(input.operationId);
      const identity = await identify(dependencies, definition, resolved);
      const existing = await readChallengeForOperation(dependencies, operationId);
      if (existing) {
        assertSameIntent(definition, existing, identity);
        if (unsentExpired(existing)) {
          await voidChallenge(dependencies, definition, existing);
        } else {
          return publish(dependencies, definition, existing, identity, {
            voidOnFailure: false,
            resendCooldownMs,
            challengeTtlMs,
          });
        }
      }
      await claimCooldown(dependencies, definition.method, identity, operationId, resendCooldownMs);
      try {
        return await persistChallenge(dependencies, definition, identity, {
          operationId,
          challengeTtlMs,
          resendCooldownMs,
        });
      } catch (error) {
        await releaseUncommittedCooldown(dependencies, definition.method, identity, operationId);
        throw error;
      }
    },
    async refresh(challengeIdInput, operationIdInput, clientKey) {
      const challengeId = uuid(challengeIdInput);
      const operationId = uuid(operationIdInput);
      const recovered = await readReplacementForOperation(
        dependencies,
        definition.method,
        challengeId,
        operationId,
      );
      if (recovered) {
        if (unsentExpired(recovered)) {
          await voidChallenge(dependencies, definition, recovered, challengeId);
        } else {
          const identity = await identityFromRow(dependencies, definition, recovered, clientKey);
          return publish(dependencies, definition, recovered, identity, {
            previousId: challengeId,
            voidOnFailure: false,
            resendCooldownMs,
            challengeTtlMs,
          });
        }
      }
      const row = await readChallenge(dependencies, definition.method, challengeId);
      const now = Date.now();
      if (row.status !== "pending" || Date.parse(row.expires_at) <= now) {
        throw new ChallengeNotFoundError();
      }
      if (Date.parse(row.retry_at) > now) {
        throw new ChallengeRateLimitError(
          Math.max(1, Math.ceil((Date.parse(row.retry_at) - now) / 1_000)),
        );
      }
      const identity = await identityFromRow(dependencies, definition, row, clientKey);
      if (identity.subjectHash !== row.subject_hash) throw new ChallengeNotFoundError();
      await claimCooldown(dependencies, definition.method, identity, operationId, resendCooldownMs);
      try {
        return await persistChallenge(dependencies, definition, identity, {
          operationId,
          replace: row,
          challengeTtlMs,
          resendCooldownMs,
        });
      } catch (error) {
        await releaseUncommittedCooldown(dependencies, definition.method, identity, operationId);
        throw error;
      }
    },
    async verify(challengeIdInput, input) {
      const code = challengeCode(input, definition.method);
      const challengeId = uuid(challengeIdInput);
      const row = await readChallenge(dependencies, definition.method, challengeId);
      if (Date.parse(row.expires_at) <= Date.now() || !row.sent_at) {
        throw new ChallengeInputError("Challenge failed");
      }
      const codeHash = await codeDigest(dependencies, definition.method, challengeId, code);
      const challenge = Object.freeze({
        challengeId,
        scene: row.scene,
        method: definition.method,
      });
      if (row.status === "consumed" && row.code_hash === codeHash) {
        return readChallengeTicket(dependencies, challenge);
      }
      if (row.status !== "pending" || row.attempt_count >= maxAttempts || row.code_hash !== codeHash) {
        if (row.status === "pending" && row.attempt_count < maxAttempts) {
          const db = orm(dependencies.database);
          await db
            .table("challenge_code")
            .where(
              expr.all(
                expr.eq(expr.col("id"), challengeId),
                expr.eq(expr.col("method"), definition.method),
                expr.eq(expr.col("status"), "pending"),
                expr.gt(expr.col("expires_at"), new Date().toISOString()),
                expr.lt(expr.col("attempt_count"), maxAttempts),
                expr.ne(expr.col("code_hash"), codeHash),
              ),
            )
            .update({
              status: expr.choose(
                expr.gte(expr.add(expr.col("attempt_count"), expr.number(1)), maxAttempts),
                "locked",
                expr.col("status"),
              ),
              attempt_count: expr.add(expr.col("attempt_count"), expr.number(1)),
            })
            .run();
        }
        throw new ChallengeInputError("Challenge failed");
      }
      const now = new Date().toISOString();
      const ticket = await prepareChallengeTicket(dependencies, challenge, {
        kind: "code",
        now,
        codeHash,
        maxAttempts,
      });
      let results: readonly { rowsWritten?: number }[];
      try {
        const db = orm(dependencies.database);
        const locks = dependencies.database.dialect === "mysql"
          ? [db.table("challenge_code").where("id", challengeId)
            .update({ attempt_count: expr.col("attempt_count") }).statement()]
          : [];
        const batch = await dependencies.database.batch([
          ...locks,
          ticket.statement,
          db
            .table("challenge_code")
            .where("id", challengeId)
            .where("scene", row.scene)
            .where("method", definition.method)
            .where("status", "pending")
            .where("expires_at", ">", now)
            .where("attempt_count", "<", maxAttempts)
            .where("code_hash", codeHash)
            .update({ status: "consumed", consumed_at: now })
            .statement(),
        ]);
        results = batch.slice(locks.length);
      } catch (error) {
        if (!isDatabaseConstraintError(error, "unique")) throw error;
        return readChallengeTicket(dependencies, challenge);
      }
      if (results[0]?.rowsWritten && results[1]?.rowsWritten) return ticket.result;
      return readChallengeTicket(dependencies, challenge);
    },
  };
  return Object.freeze(provider);
}

async function persistChallenge(
  dependencies: ChallengeDependencies,
  definition: CodeChallengeProviderDefinition,
  identity: CodeIdentity,
  input: Readonly<{
    operationId: string;
    replace?: CodeChallengeRow;
    challengeTtlMs: number;
    resendCooldownMs: number;
  }>,
) {
  const now = new Date();
  const challengeId = input.replace
    ? await deterministicUuid(`code:${definition.method}:${input.replace.id}`)
    : input.operationId;
  const code = await generateCode(dependencies, definition.method, challengeId);
  const expiresAt = new Date(now.getTime() + input.challengeTtlMs);
  const retryAt = new Date(now.getTime() + input.resendCooldownMs);
  const protectedSubject = await dependencies.crypto.encrypt(
    identity.subject,
    definition.subjectProtectionPurpose,
  );
  const codeHash = await codeDigest(dependencies, definition.method, challengeId, code);
  const db = orm(dependencies.database);
  const insert = input.replace
    ? db
      .table("challenge_code")
      .insertUsing(
        [
          "id",
          "operation_id",
          "scene",
          "method",
          "subject_hash",
          "subject_ciphertext",
          "code_hash",
          "status",
          "attempt_count",
          "replacement_id",
          "expires_at",
          "retry_at",
          "created_at",
          "sent_at",
          "consumed_at",
        ],
        "select ?,?,?,?,?,?,?,'pending',0,null,?,?,?,null,null from challenge_code where id=? and scene=? and method=? and subject_hash=? and status='pending' and expires_at>?",
        challengeId,
        input.operationId,
        identity.scene,
        definition.method,
        identity.subjectHash,
        protectedSubject,
        codeHash,
        expiresAt.toISOString(),
        retryAt.toISOString(),
        now.toISOString(),
        input.replace.id,
        input.replace.scene,
        definition.method,
        input.replace.subject_hash,
        now.toISOString(),
      )
      .statement()
    : db
      .table("challenge_code")
      .insert({
        id: challengeId,
        operation_id: input.operationId,
        scene: identity.scene,
        method: definition.method,
        subject_hash: identity.subjectHash,
        subject_ciphertext: protectedSubject,
        code_hash: codeHash,
        status: "pending",
        attempt_count: 0,
        replacement_id: null,
        expires_at: expiresAt.toISOString(),
        retry_at: retryAt.toISOString(),
        created_at: now.toISOString(),
        sent_at: null,
        consumed_at: null,
      })
      .statement();
  const link = input.replace
    ? db
      .table("challenge_code")
      .where(
        expr.all(
          expr.eq(expr.col("id"), input.replace.id),
          expr.eq(expr.col("scene"), input.replace.scene),
          expr.eq(expr.col("method"), definition.method),
          expr.eq(expr.col("subject_hash"), input.replace.subject_hash),
          expr.eq(expr.col("status"), "pending"),
          expr.gt(expr.col("expires_at"), now.toISOString()),
          expr.any(
            expr.isNull(expr.col("replacement_id")),
            expr.eq(expr.col("replacement_id"), challengeId),
          ),
        ),
      )
      .update({ replacement_id: challengeId })
      .statement()
    : undefined;
  try {
    const results = await dependencies.database.batch(link ? [insert, link] : [insert]);
    const inserted = Boolean(results[0]?.rowsWritten);
    const linked = !link || Boolean(results[1]?.rowsWritten);
    if (!inserted || !linked) {
      if (inserted) {
        const db = orm(dependencies.database);
        await db
          .table("challenge_code")
          .where("id", challengeId)
          .where("method", definition.method)
          .where("status", "pending")
          .whereNull("sent_at")
          .delete()
          .run();
      }
      throw new ChallengeNotFoundError();
    }
  } catch (error) {
    if (!(error instanceof ChallengeNotFoundError) && !isDatabaseConstraintError(error, "unique")) {
      throw error;
    }
    const recovered = await readChallengeForOperation(dependencies, input.operationId);
    if (recovered) {
      assertSameIntent(definition, recovered, identity);
      return publish(dependencies, definition, recovered, identity, {
        previousId: input.replace?.id,
        voidOnFailure: false,
        resendCooldownMs: input.resendCooldownMs,
        challengeTtlMs: input.challengeTtlMs,
      });
    }
    if (error instanceof ChallengeNotFoundError) throw error;
    throw new ChallengeNotFoundError("Challenge was refreshed by another operation", { cause: error });
  }
  const row = await readChallenge(dependencies, definition.method, challengeId);
  return publish(dependencies, definition, row, identity, {
    previousId: input.replace?.id,
    voidOnFailure: true,
    resendCooldownMs: input.resendCooldownMs,
    challengeTtlMs: input.challengeTtlMs,
  });
}

async function publish(
  dependencies: ChallengeDependencies,
  definition: CodeChallengeProviderDefinition,
  row: CodeChallengeRow,
  identity: CodeIdentity,
  input: Readonly<{
    previousId?: string;
    voidOnFailure: boolean;
    resendCooldownMs: number;
    challengeTtlMs: number;
  }>,
) {
  if (unsentExpired(row)) {
    await voidChallenge(dependencies, definition, row, input.previousId);
    throw new ChallengeNotFoundError();
  }
  let delivered = Boolean(row.sent_at);
  if (row.status === "pending" && !delivered && Date.parse(row.expires_at) > Date.now()) {
    try {
      await definition.deliver({
        challengeId: row.id,
        scene: row.scene,
        subject: identity.subject,
        code: await generateCode(dependencies, definition.method, row.id),
        expiresInMinutes: remainingMinutes(row.expires_at, input.challengeTtlMs),
        expiresAt: row.expires_at,
      });
    } catch (error) {
      if (input.voidOnFailure) await voidChallenge(dependencies, definition, row, input.previousId);
      throw error;
    }
    const db = orm(dependencies.database);
    const marked = await db
      .table("challenge_code")
      .where("id", row.id)
      .where("method", definition.method)
      .where("status", "pending")
      .whereNull("sent_at")
      .update({ sent_at: new Date().toISOString() })
      .run();
    if (!marked.rowsWritten) {
      const current = await readChallenge(dependencies, definition.method, row.id);
      if (!current.sent_at) throw new ChallengeNotFoundError();
    }
    delivered = true;
  }
  if (!delivered) throw new ChallengeNotFoundError();
  if (input.previousId) {
    const db = orm(dependencies.database);
    await db
      .table("challenge_code")
      .where("id", input.previousId)
      .where("method", definition.method)
      .where("replacement_id", row.id)
      .where("status", "pending")
      .update({ status: "superseded" })
      .run();
  }
  return definition.challengeResult({
    challengeId: row.id,
    scene: row.scene,
    method: definition.method,
    expiresAt: row.expires_at,
    retryAfterSeconds: Math.max(0, Math.ceil((Date.parse(row.retry_at) - Date.now()) / 1_000)),
    subjectMasked: identity.subjectMasked,
  });
}

async function voidChallenge(
  dependencies: ChallengeDependencies,
  definition: CodeChallengeProviderDefinition,
  row: CodeChallengeRow,
  previousId?: string,
) {
  const db = orm(dependencies.database);
  await db
    .table("challenge_code")
    .where("id", row.id)
    .where("method", definition.method)
    .where("operation_id", row.operation_id)
    .where("status", "pending")
    .whereNull("sent_at")
    .delete()
    .run();
  if (previousId) {
    const db = orm(dependencies.database);
    await db
      .table("challenge_code")
      .where("id", previousId)
      .where("method", definition.method)
      .where("status", "pending")
      .where("replacement_id", row.id)
      .update({ replacement_id: null })
      .run();
  }
  await releaseUncommittedCooldown(
    dependencies,
    definition.method,
    { scene: row.scene, subjectHash: row.subject_hash },
    row.operation_id ?? "",
  );
}

async function identityFromRow(
  dependencies: ChallengeDependencies,
  definition: CodeChallengeProviderDefinition,
  row: CodeChallengeRow,
  clientKey: string,
) {
  const subject = await dependencies.crypto.decrypt(
    row.subject_ciphertext,
    definition.subjectProtectionPurpose,
  );
  return identify(dependencies, definition, { scene: row.scene, subject, clientKey });
}

async function identify(
  dependencies: ChallengeDependencies,
  definition: CodeChallengeProviderDefinition,
  input: Readonly<{ scene: string; subject: string; clientKey: string }>,
): Promise<CodeIdentity> {
  const scene = boundedScene(input.scene);
  const subject = definition.normalizeSubject(input.subject);
  boundedText(input.clientKey, "clientKey", 2_048, new ChallengeInputError("Invalid clientKey"));
  return Object.freeze({
    scene,
    subject,
    subjectMasked: definition.maskSubject(subject),
    subjectHash: await challengeSubjectHash(dependencies, definition.method, subject),
  });
}

function remainingMinutes(expiresAt: string, challengeTtlMs: number) {
  const remainingMs = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(remainingMs)) return Math.max(1, Math.round(challengeTtlMs / 60_000));
  return Math.max(1, Math.ceil(remainingMs / 60_000));
}

function unsentExpired(row: CodeChallengeRow) {
  return row.status === "pending" && !row.sent_at && Date.parse(row.expires_at) <= Date.now();
}

function assertSameIntent(
  definition: CodeChallengeProviderDefinition,
  row: CodeChallengeRow,
  identity: CodeIdentity,
) {
  if (row.scene !== identity.scene || row.method !== definition.method || row.subject_hash !== identity.subjectHash) {
    throw new ChallengeInputError("Challenge operation conflicts with its original intent");
  }
}

async function readChallenge(
  dependencies: ChallengeDependencies,
  method: CodeChallengeMethod,
  challengeId: string,
) {
  const row = await readChallengeFor(dependencies, "id=? and method=?", [challengeId, method]);
  if (!row) throw new ChallengeNotFoundError();
  return row;
}

async function readChallengeForOperation(dependencies: ChallengeDependencies, operationId: string) {
  return readChallengeFor(dependencies, "operation_id=?", [operationId]);
}

async function readReplacementForOperation(
  dependencies: ChallengeDependencies,
  method: CodeChallengeMethod,
  previousChallengeId: string,
  operationId: string,
) {
  const db = orm(dependencies.database);
  return db
    .table("challenge_code")
    .as("previous")
    .selectRaw(`current.${codeColumns.split(",").join(",current.")}`)
    .joinRaw("join challenge_code current on current.id=previous.replacement_id")
    .whereRaw("previous.id=? and previous.method=? and current.operation_id=? and current.method=?")
    .limitRaw("1")
    .statement(previousChallengeId, method, operationId, method)
    .first<CodeChallengeRow>();
}

async function readChallengeFor(
  dependencies: ChallengeDependencies,
  where: string,
  values: readonly unknown[],
) {
  const db = orm(dependencies.database);
  return db
    .table("challenge_code")
    .selectRaw(codeColumns)
    .whereRaw(where)
    .limitRaw("1")
    .statement(...values)
    .first<CodeChallengeRow>();
}

async function claimCooldown(
  dependencies: ChallengeDependencies,
  method: CodeChallengeMethod,
  identity: CodeIdentity,
  operationId: string,
  resendCooldownMs: number,
) {
  const now = new Date();
  const nowIso = now.toISOString();
  const retryAt = new Date(now.getTime() + resendCooldownMs).toISOString();
  const db = orm(dependencies.database);
  const updated = await db
    .table("challenge_code_cooldown")
    .where(
      expr.all(
        expr.eq(expr.col("method"), method),
        expr.eq(expr.col("subject_hash"), identity.subjectHash),
        expr.eq(expr.col("scene"), identity.scene),
        expr.any(
          expr.lte(expr.col("retry_at"), nowIso),
          expr.eq(expr.col("operation_id"), operationId),
        ),
      ),
    )
    .update({ operation_id: operationId, retry_at: retryAt, updated_at: nowIso })
    .run();
  if (updated.rowsWritten) return;
  try {
    const db = orm(dependencies.database);
    const inserted = await db
      .table("challenge_code_cooldown")
      .insert({
        method,
        subject_hash: identity.subjectHash,
        scene: identity.scene,
        operation_id: operationId,
        retry_at: retryAt,
        updated_at: nowIso,
      })
      .run();
    if (inserted.rowsWritten) return;
  } catch (error) {
    if (!isDatabaseConstraintError(error, "unique")) throw error;
  }
  const current = await db
    .table("challenge_code_cooldown")
    .select("operation_id", "retry_at")
    .where("method", method)
    .where("subject_hash", identity.subjectHash)
    .where("scene", identity.scene)
    .first<{ operation_id: string; retry_at: string }>();
  if (current?.operation_id === operationId) return;
  throw new ChallengeRateLimitError(
    Math.max(1, Math.ceil((Date.parse(current?.retry_at ?? retryAt) - now.getTime()) / 1_000)),
  );
}

async function releaseUncommittedCooldown(
  dependencies: ChallengeDependencies,
  method: CodeChallengeMethod,
  identity: Readonly<{ scene: string; subjectHash: string }>,
  operationId: string,
) {
  const committed = await readChallengeForOperation(dependencies, operationId);
  if (committed) return;
  const db = orm(dependencies.database);
  await db
    .table("challenge_code_cooldown")
    .where("method", method)
    .where("subject_hash", identity.subjectHash)
    .where("scene", identity.scene)
    .where("operation_id", operationId)
    .delete()
    .run();
}

async function generateCode(
  dependencies: ChallengeDependencies,
  method: CodeChallengeMethod,
  challengeId: string,
) {
  const digest = await dependencies.crypto.digest(
    `code:${challengeId}`,
    `challenge.${method}-code-generation`,
  );
  const normalized = digest.replaceAll("-", "+").replaceAll("_", "/");
  const bytes = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  const value =
    ((bytes.charCodeAt(0) << 24) >>> 0) +
    (bytes.charCodeAt(1) << 16) +
    (bytes.charCodeAt(2) << 8) +
    bytes.charCodeAt(3);
  return String(value % 1_000_000).padStart(6, "0");
}

function codeDigest(
  dependencies: ChallengeDependencies,
  method: CodeChallengeMethod,
  challengeId: string,
  code: string,
) {
  return dependencies.crypto.digest(`code:${challengeId}:${code}`, `challenge.${method}-code`);
}

function challengeCode(input: ChallengeVerifyInput, method: CodeChallengeMethod) {
  if (input.method !== method || !("code" in input)) throw new ChallengeInputError("Challenge failed");
  const code = input.code.trim();
  if (!/^\d{6}$/.test(code)) throw new ChallengeInputError("Challenge failed");
  return code;
}

function positiveInteger(value: number, field: string) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`Invalid challenge ${field}`);
  return value;
}
