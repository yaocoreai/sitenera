import { orm } from "@platform/database/builder.ts";
import type { DatabaseStatement } from "@platform/capability/contracts.ts";
import type {
  ChallengeDependencies,
  ChallengeMethod,
  ChallengeTicketResult,
} from "./contracts.ts";
import { ChallengeInputError, ChallengeTicketError } from "./errors.ts";
import { ticketScene } from "./text.ts";

const ticketTtlSeconds = 120;
const ticketPurpose = "challenge.ticket-token";

export type PreparedChallengeTicket = Readonly<{
  result: ChallengeTicketResult;
  statement: DatabaseStatement;
}>;

export async function prepareChallengeTicket(
  dependencies: ChallengeDependencies,
  challenge: Readonly<{
    challengeId: string;
    scene: string;
    method: ChallengeMethod;
  }>,
  guard:
    | Readonly<{ kind: "slider"; now: string }>
    | Readonly<{
        kind: "code";
        now: string;
        codeHash: string;
        maxAttempts: number;
      }>,
): Promise<PreparedChallengeTicket> {
  const ticket = ticketToken();
  const tokenHash = await hash(ticket);
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + ticketTtlSeconds * 1_000).toISOString();
  const tokenCiphertext = await dependencies.crypto.encrypt(ticket, ticketPurpose);
  const values = [
    tokenHash,
    challenge.challengeId,
    challenge.scene,
    challenge.method,
    tokenCiphertext,
    expiresAt,
    createdAt.toISOString(),
  ];
  const db = orm(dependencies.database);
  const statement = guard.kind === "slider"
    ? db
      .table("challenge_ticket")
      .insertUsing(
        [
          "token_hash",
          "challenge_id",
          "scene",
          "method",
          "subject_hash",
          "token_ciphertext",
          "status",
          "expires_at",
          "created_at",
          "consumed_at",
        ],
        "select ?,?,?,?,null,?,'pending',?,?,null from challenge_slider where id=? and scene=? and method=? and status='pending' and expires_at>?",
      )
      .statement(...values, challenge.challengeId, challenge.scene, challenge.method, guard.now)
    : db
      .table("challenge_ticket")
      .insertUsing(
        [
          "token_hash",
          "challenge_id",
          "scene",
          "method",
          "subject_hash",
          "token_ciphertext",
          "status",
          "expires_at",
          "created_at",
          "consumed_at",
        ],
        "select ?,?,?,?,subject_hash,?,'pending',?,?,null from challenge_code where id=? and scene=? and method=? and status='pending' and expires_at>? and attempt_count<? and code_hash=?",
      )
      .statement(
        ...values,
        challenge.challengeId,
        challenge.scene,
        challenge.method,
        guard.now,
        guard.maxAttempts,
        guard.codeHash,
      );
  return Object.freeze({
    result: ticketResult(ticket, challenge, expiresAt),
    statement,
  });
}

export async function readChallengeTicket(
  dependencies: ChallengeDependencies,
  challenge: Readonly<{
    challengeId: string;
    scene: string;
    method: ChallengeMethod;
  }>,
) {
  const db = orm(dependencies.database);
  const row = await db
    .table("challenge_ticket")
    .select("token_ciphertext", "expires_at")
    .where("challenge_id", challenge.challengeId)
    .where("scene", challenge.scene)
    .where("method", challenge.method)
    .where("status", "pending")
    .where("expires_at", ">", new Date().toISOString())
    .limit(1)
    .first<{ token_ciphertext: string; expires_at: string }>();
  if (!row) throw new ChallengeInputError("Challenge failed");
  try {
    const ticket = await dependencies.crypto.decrypt(row.token_ciphertext, ticketPurpose);
    return ticketResult(ticket, challenge, row.expires_at);
  } catch (error) {
    throw new ChallengeInputError("Challenge failed", { cause: error });
  }
}

export async function readPendingChallengeTicket(
  dependencies: ChallengeDependencies,
  expectation: Readonly<{
    scene: string;
    method: ChallengeMethod;
    subject?: string;
  }>,
  ticketInput: string,
) {
  const scene = ticketScene(expectation.scene);
  const method = challengeMethod(expectation.method);
  const subjectHash = expectation.subject === undefined
    ? undefined
    : await challengeSubjectHash(dependencies, method, expectation.subject);
  const ticket = ticketInput.trim();
  if (!/^vt-[a-z0-9-]{8,160}$/i.test(ticket)) throw new ChallengeTicketError();
  const tokenHash = await hash(ticket);
  const now = new Date().toISOString();
  const db = orm(dependencies.database);
  const row = await db
    .table("challenge_ticket")
    .selectRaw("challenge_id,scene,method,expires_at")
    .whereRaw(
      `token_hash=? and scene=? and method=? and status='pending' and expires_at>? and ${subjectHash ? "subject_hash=?" : "subject_hash is null"}`,
    )
    .statement(tokenHash, scene, method, now, ...(subjectHash ? [subjectHash] : []))
    .first<{
      challenge_id: string;
      scene: string;
      method: ChallengeMethod;
      expires_at: string;
    }>();
  if (!row) throw new ChallengeTicketError();
  return Object.freeze({
    challengeId: row.challenge_id,
    scene: row.scene,
    method: row.method,
    expiresAt: row.expires_at,
    tokenHash,
    now,
    subjectHash,
  });
}

export async function consumeChallengeTicket(
  dependencies: ChallengeDependencies,
  expectation: Readonly<{
    scene: string;
    method: ChallengeMethod;
    subject?: string;
  }>,
  ticketInput: string,
) {
  const pending = await readPendingChallengeTicket(dependencies, expectation, ticketInput);
  const { tokenHash, now, subjectHash } = pending;
  const db = orm(dependencies.database);
  const consumed = await db
    .table("challenge_ticket")
    .updateRaw("status='consumed',consumed_at=?")
    .whereRaw(
      `token_hash=? and scene=? and method=? and status='pending' and expires_at>? and ${subjectHash ? "subject_hash=?" : "subject_hash is null"}`,
    )
    .statement(
      now,
      tokenHash,
      pending.scene,
      pending.method,
      now,
      ...(subjectHash ? [subjectHash] : []),
    )
    .run();
  if (!consumed.rowsWritten) throw new ChallengeTicketError();
  return Object.freeze({
    challengeId: pending.challengeId,
    scene: pending.scene,
    method: pending.method,
    expiresAt: pending.expiresAt,
  });
}

export function challengeSubjectHash(
  dependencies: ChallengeDependencies,
  method: ChallengeMethod,
  subject: string,
) {
  return dependencies.crypto.digest(subject, `challenge.${method}-index`);
}

function challengeMethod(value: unknown): ChallengeMethod {
  if (value !== "slider-only" && value !== "slider" && value !== "email") {
    throw new ChallengeTicketError();
  }
  return value;
}

function ticketResult(
  ticket: string,
  challenge: Readonly<{ scene: string; method: ChallengeMethod }>,
  expiresAt: string,
): ChallengeTicketResult {
  return Object.freeze({
    verified: true as const,
    ticket,
    scene: challenge.scene,
    method: challenge.method,
    expiresAt,
  });
}

function ticketToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `vt-${crypto.randomUUID()}-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

async function hash(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
