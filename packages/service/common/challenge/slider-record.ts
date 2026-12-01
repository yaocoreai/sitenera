import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { isDatabaseConstraintError } from "../database/error.ts";
import type { ChallengeDependencies, ChallengeMethod } from "./contracts.ts";
import { ChallengeInputError, ChallengeNotFoundError } from "./errors.ts";
import {
  prepareChallengeTicket,
  readChallengeTicket,
} from "./ticket.ts";
import { boundedScene, deterministicUuid, uuid } from "./text.ts";

export const challengeTtlSeconds = 300;
const sliderPurpose = "challenge.slider";

type SliderStatus = "pending" | "consumed" | "locked" | "expired" | "superseded";

export type SliderChallengeRecord = Readonly<{
  challengeId: string;
  operationId: string;
  scene: string;
  method: "slider-only" | "slider";
  status: SliderStatus;
  attemptCount: number;
  replacementId?: string;
  createdAt: string;
  expiresAt: string;
  sliderOnly?: Readonly<{
    minDurationMs: number;
    maxDurationMs: number;
    minTrailPoints: number;
    minDistance: number;
  }>;
  slider?: Readonly<{
    seed: string;
    solutionX: number;
    solutionY: number;
    tolerance: number;
    source?: string;
  }>;
}>;

type PreparedSliderChallenge = Readonly<{
  record: SliderChallengeRecord;
  payloadCiphertext: string;
}>;

export async function prepareSliderChallengeRecord(
  dependencies: ChallengeDependencies,
  input: Readonly<{
    operationId: string;
    scene: string;
    method: "slider-only" | "slider";
    sliderOnly?: SliderChallengeRecord["sliderOnly"];
    slider?: SliderChallengeRecord["slider"];
    replace?: SliderChallengeRecord;
  }>,
): Promise<PreparedSliderChallenge> {
  const challengeId = input.replace
    ? await deterministicUuid(`slider:${input.replace.challengeId}`)
    : crypto.randomUUID();
  const operationId = uuid(input.operationId);
  const now = new Date();
  const scene = boundedScene(input.scene);
  const expiresAt = new Date(now.getTime() + challengeTtlSeconds * 1_000).toISOString();
  const payloadCiphertext = await dependencies.crypto.encrypt(
    JSON.stringify({
      ...(input.sliderOnly ? { sliderOnly: input.sliderOnly } : {}),
      ...(input.slider ? { slider: input.slider } : {}),
    }),
    sliderPurpose,
  );
  return Object.freeze({
    payloadCiphertext,
    record: Object.freeze({
      challengeId,
      operationId,
      scene,
      method: input.method,
      status: "pending" as const,
      attemptCount: 0,
      createdAt: now.toISOString(),
      expiresAt,
      ...(input.sliderOnly ? { sliderOnly: input.sliderOnly } : {}),
      ...(input.slider ? { slider: input.slider } : {}),
    }),
  });
}

export async function persistSliderChallenge(
  dependencies: ChallengeDependencies,
  prepared: PreparedSliderChallenge,
) {
  const record = prepared.record;
  try {
    const db = orm(dependencies.database);
    const written = await db
      .table("challenge_slider")
      .insert({
        id: record.challengeId,
        operation_id: record.operationId,
        scene: record.scene,
        method: record.method,
        payload_ciphertext: prepared.payloadCiphertext,
        status: "pending",
        attempt_count: 0,
        replacement_id: null,
        expires_at: record.expiresAt,
        created_at: record.createdAt,
        consumed_at: null,
      })
      .run();
    if (!written.rowsWritten) throw new ChallengeNotFoundError();
    return record;
  } catch (error) {
    if (error instanceof ChallengeNotFoundError) throw error;
    if (!isDatabaseConstraintError(error, "unique")) throw error;
    const recovered = await readSliderChallengeForOperation(
      dependencies,
      record.operationId,
      record.scene,
      record.method,
    );
    if (recovered) return recovered;
    throw error;
  }
}

export async function readSliderChallenge(
  dependencies: ChallengeDependencies,
  challengeIdInput: string,
  method: "slider-only" | "slider",
  allowConsumed = false,
) {
  const record = await readSliderChallengeRecord(dependencies, "id", uuid(challengeIdInput));
  if (
    !record ||
    record.method !== method ||
    !(record.status === "pending" || (allowConsumed && record.status === "consumed")) ||
    Date.parse(record.expiresAt) <= Date.now()
  ) {
    throw new ChallengeNotFoundError();
  }
  return record;
}

export async function readSliderChallengeForOperation(
  dependencies: ChallengeDependencies,
  operationIdInput: string,
  sceneInput: string,
  method: "slider-only" | "slider",
) {
  const record = await readSliderChallengeRecord(
    dependencies,
    "operation_id",
    uuid(operationIdInput),
  );
  if (!record) return undefined;
  if (record.scene !== boundedScene(sceneInput) || record.method !== method) {
    throw new ChallengeInputError("Challenge operation conflicts with its original intent");
  }
  return followSliderReplacement(dependencies, record);
}

async function followSliderReplacement(
  dependencies: ChallengeDependencies,
  record: SliderChallengeRecord,
) {
  const seen = new Set<string>();
  let current = record;
  while (current.status === "superseded" && current.replacementId && !seen.has(current.challengeId)) {
    seen.add(current.challengeId);
    const next = await readSliderChallengeRecord(dependencies, "id", current.replacementId);
    if (!next || next.scene !== current.scene || next.method !== current.method) return current;
    current = next;
  }
  return current;
}

export async function completeSliderChallenge(
  dependencies: ChallengeDependencies,
  record: SliderChallengeRecord,
) {
  const challenge = Object.freeze({
    challengeId: record.challengeId,
    scene: record.scene,
    method: record.method satisfies ChallengeMethod,
  });
  if (record.status === "consumed") return readChallengeTicket(dependencies, challenge);
  const now = new Date().toISOString();
  const ticket = await prepareChallengeTicket(dependencies, challenge, { kind: "slider", now });
  let results: readonly { rowsWritten?: number }[];
  try {
    const db = orm(dependencies.database);
    results = await dependencies.database.batch([
      ticket.statement,
      db
        .table("challenge_slider")
        .where("id", record.challengeId)
        .where("scene", record.scene)
        .where("method", record.method)
        .where("status", "pending")
        .where("expires_at", ">", now)
        .where("attempt_count", "<", 5)
        .update({ status: "consumed", consumed_at: now })
        .statement(),
    ]);
  } catch (error) {
    if (!isDatabaseConstraintError(error, "unique")) throw error;
    return readChallengeTicket(dependencies, challenge);
  }
  if (results[0]?.rowsWritten && results[1]?.rowsWritten) return ticket.result;
  return readChallengeTicket(dependencies, challenge);
}

export async function replaceSliderChallenge(
  dependencies: ChallengeDependencies,
  previous: SliderChallengeRecord,
  replacement: PreparedSliderChallenge,
) {
  const now = replacement.record.createdAt;
  const record = replacement.record;
  try {
    const db = orm(dependencies.database);
    const results = await dependencies.database.batch([
      db
        .table("challenge_slider")
        .insertUsing(
          [
            "id",
            "operation_id",
            "scene",
            "method",
            "payload_ciphertext",
            "status",
            "attempt_count",
            "replacement_id",
            "expires_at",
            "created_at",
            "consumed_at",
          ],
          "select ?,?,?,?,?,'pending',0,null,?,?,null from challenge_slider where id=? and scene=? and method=? and status='pending' and expires_at>?",
          record.challengeId,
          record.operationId,
          record.scene,
          record.method,
          replacement.payloadCiphertext,
          record.expiresAt,
          record.createdAt,
          previous.challengeId,
          previous.scene,
          previous.method,
          now,
        )
        .statement(),
      db
        .table("challenge_slider")
        .where("id", previous.challengeId)
        .where("scene", previous.scene)
        .where("method", previous.method)
        .where("status", "pending")
        .where("expires_at", ">", now)
        .update({ status: "superseded", replacement_id: record.challengeId })
        .statement(),
    ]);
    if (results[0]?.rowsWritten && results[1]?.rowsWritten) return record;
  } catch (error) {
    if (!isDatabaseConstraintError(error, "unique")) throw error;
  }
  const recovered = await readSliderReplacementForOperation(
    dependencies,
    previous.challengeId,
    record.operationId,
    previous.method,
  );
  if (recovered) return recovered;
  throw new ChallengeNotFoundError();
}

export async function readSliderReplacementForOperation(
  dependencies: ChallengeDependencies,
  previousChallengeId: string,
  operationId: string,
  method: "slider-only" | "slider",
) {
  const db = orm(dependencies.database);
  const row = await db
    .table("challenge_slider")
    .as("previous")
    .project(
      expr.col("current.id"),
      expr.col("current.operation_id"),
      expr.col("current.scene"),
      expr.col("current.method"),
      expr.col("current.payload_ciphertext"),
      expr.col("current.status"),
      expr.col("current.attempt_count"),
      expr.col("current.replacement_id"),
      expr.col("current.created_at"),
      expr.col("current.expires_at"),
    )
    .join(
      "challenge_slider",
      "current",
      expr.eq(expr.col("current.id"), expr.col("previous.replacement_id")),
    )
    .where(
      expr.all(
        expr.eq(expr.col("previous.id"), uuid(previousChallengeId)),
        expr.eq(expr.col("previous.method"), method),
        expr.eq(expr.col("current.operation_id"), uuid(operationId)),
        expr.eq(expr.col("current.method"), method),
      ),
    )
    .limit(1)
    .first<SliderChallengeRow>();
  return row ? decodeSliderChallenge(dependencies, row) : undefined;
}

export async function recordSliderFailure(
  dependencies: ChallengeDependencies,
  record: SliderChallengeRecord,
) {
  const db = orm(dependencies.database);
  await db
    .table("challenge_slider")
    .where(
      expr.all(
        expr.eq(expr.col("id"), record.challengeId),
        expr.eq(expr.col("method"), record.method),
        expr.eq(expr.col("status"), "pending"),
        expr.gt(expr.col("expires_at"), new Date().toISOString()),
        expr.lt(expr.col("attempt_count"), expr.number(5)),
      ),
    )
    .update({
      status: expr.choose(
        expr.gte(expr.add(expr.col("attempt_count"), expr.number(1)), expr.number(5)),
        "locked",
        expr.col("status"),
      ),
      attempt_count: expr.add(expr.col("attempt_count"), expr.number(1)),
    })
    .run();
}

async function readSliderChallengeRecord(
  dependencies: ChallengeDependencies,
  field: "id" | "operation_id",
  value: string,
) {
  const db = orm(dependencies.database);
  const row = await db
    .table("challenge_slider")
    .selectRaw(
      "id,operation_id,scene,method,payload_ciphertext,status,attempt_count,replacement_id,created_at,expires_at",
    )
    .whereRaw(`${field}=?`)
    .limitRaw("1")
    .statement(value)
    .first<SliderChallengeRow>();
  return row ? decodeSliderChallenge(dependencies, row) : undefined;
}

type SliderChallengeRow = Readonly<{
  id: string;
  operation_id: string;
  scene: string;
  method: string;
  payload_ciphertext: string;
  status: string;
  attempt_count: number;
  replacement_id: string | null;
  created_at: string;
  expires_at: string;
}>;

async function decodeSliderChallenge(
  dependencies: ChallengeDependencies,
  row: SliderChallengeRow,
): Promise<SliderChallengeRecord> {
  if (
    (row.method !== "slider-only" && row.method !== "slider") ||
    !["pending", "consumed", "locked", "expired", "superseded"].includes(row.status)
  ) {
    throw new ChallengeNotFoundError("Challenge is invalid");
  }
  try {
    const payload = JSON.parse(
      await dependencies.crypto.decrypt(row.payload_ciphertext, sliderPurpose),
    ) as Pick<SliderChallengeRecord, "sliderOnly" | "slider">;
    return Object.freeze({
      challengeId: row.id,
      operationId: row.operation_id,
      scene: row.scene,
      method: row.method,
      status: row.status as SliderStatus,
      attemptCount: Number(row.attempt_count),
      ...(row.replacement_id ? { replacementId: row.replacement_id } : {}),
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      ...(payload.sliderOnly ? { sliderOnly: payload.sliderOnly } : {}),
      ...(payload.slider ? { slider: payload.slider } : {}),
    });
  } catch (error) {
    if (error instanceof ChallengeNotFoundError) throw error;
    throw new ChallengeNotFoundError("Challenge is invalid", { cause: error });
  }
}
