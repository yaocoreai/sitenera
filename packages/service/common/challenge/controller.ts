import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { RequestContext } from "../route/controller.ts";
import type { ChallengeMethod, ChallengeVerifyInput } from "./contracts.ts";
import {
  ChallengeInputError,
  ChallengeNotFoundError,
  ChallengeRateLimitError,
  ChallengeTicketError,
} from "./errors.ts";
import { challengeClientKey, challengeQuotaSubject, consumePublicChallengeQuota } from "./quota.ts";
import { adminPasswordResetScene, isPublicChallengeScene } from "./scenes.ts";
import { uuid } from "./text.ts";
import { challengeValidator } from "./validator.ts";

export async function issueChallenge(ctx: RequestContext) {
  const body = ctx.parse(challengeValidator.issue, ctx.body, "body");
  const clientKey = challengeClientKey(ctx);
  try {
    const challenge = await ctx.app.challenge();
    await consumePublicChallengeQuota(await ctx.app.cache(), "issue", challengeQuotaSubject(ctx));
    if (body.method === "email" && body.scene === adminPasswordResetScene) {
      throw new ChallengeInputError("Challenge failed");
    }
    const issued = body.method === "email"
      ? await challenge.issue({
          scene: body.scene,
          method: "email",
          operationId: body.operationId,
          email: body.email,
          clientKey,
        })
      : await challenge.issue(body);
    return ctx.json(issued);
  } catch (error) {
    failChallenge(ctx, error);
  }
}

export async function verifyChallenge(ctx: RequestContext) {
  const body = ctx.parse(challengeValidator.verify, ctx.body, "body");
  try {
    const scene = await readIssuedScene(await ctx.app.database(), body.method, body.challengeId);
    if (body.method === "email" && (scene === undefined || !isPublicChallengeScene(scene))) {
      ctx.fail(400, "challenge_invalid", "Challenge failed");
    }
    if (scene === undefined || !isPublicChallengeScene(scene)) {
      ctx.fail(404, "challenge_not_found", "Challenge not found");
    }
    const challenge = await ctx.app.challenge();
    const verified = await challenge.verify(body.challengeId, verifyInput(body));
    return ctx.json(verified);
  } catch (error) {
    failChallenge(ctx, error);
  }
}

export async function refreshChallenge(ctx: RequestContext) {
  const body = ctx.parse(challengeValidator.refresh, ctx.body, "body");
  const clientKey = challengeClientKey(ctx);
  try {
    const challenge = await ctx.app.challenge();
    await consumePublicChallengeQuota(await ctx.app.cache(), "refresh", challengeQuotaSubject(ctx));
    const scene = await readIssuedScene(await ctx.app.database(), body.method, body.challengeId);
    if (
      (body.method === "email" && scene === adminPasswordResetScene)
      || (scene !== undefined && !isPublicChallengeScene(scene))
    ) {
      ctx.fail(404, "challenge_not_found", "Challenge not found");
    }
    const refreshed = await challenge.refresh(
      body.challengeId,
      body.method,
      body.operationId,
      clientKey,
    );
    return ctx.json(refreshed);
  } catch (error) {
    failChallenge(ctx, error);
  }
}

function failChallenge(ctx: RequestContext, error: unknown): never {
  if (error instanceof ChallengeRateLimitError) {
    ctx.header("retry-after", String(error.retryAfterSeconds));
    ctx.fail(429, "challenge_rate_limited", error.message, {
      retryAfterSeconds: error.retryAfterSeconds,
    });
  }
  if (error instanceof ChallengeNotFoundError) {
    ctx.fail(404, "challenge_not_found", "Challenge not found");
  }
  if (error instanceof ChallengeTicketError) {
    ctx.fail(400, "challenge_invalid", "Challenge failed");
  }
  if (error instanceof ChallengeInputError) {
    ctx.fail(400, "challenge_invalid", error.message || "Challenge failed");
  }
  throw error;
}

async function readIssuedScene(
  database: Database,
  method: ChallengeMethod,
  challengeId: string,
) {
  const table = method === "email" ? "challenge_code" : "challenge_slider";
  const db = orm(database);
  const row = await db
    .table(fromExpression(table))
    .selectRaw("scene")
    .whereRaw("id=? and method=?")
    .statement(uuid(challengeId), method)
    .first<{ scene: string }>();
  return row?.scene;
}

function verifyInput(body: {
  method: "slider";
  responseX: number;
  responseY?: number;
} | {
  method: "slider-only";
  responseX: number;
  responseY?: number;
  duration?: number;
  targetType?: string;
  trail?: readonly (readonly [number, number])[];
} | {
  method: "email";
  code: string;
}): ChallengeVerifyInput {
  if (body.method === "email") return { method: "email", code: body.code };
  if (body.method === "slider") {
    return {
      method: "slider",
      responseX: body.responseX,
      ...(body.responseY === undefined ? {} : { responseY: body.responseY }),
    };
  }
  return {
    method: "slider-only",
    responseX: body.responseX,
    ...(body.responseY === undefined ? {} : { responseY: body.responseY }),
    ...(body.duration === undefined ? {} : { duration: body.duration }),
    ...(body.targetType === undefined ? {} : { targetType: body.targetType }),
    ...(body.trail === undefined ? {} : { trail: body.trail }),
  };
}
