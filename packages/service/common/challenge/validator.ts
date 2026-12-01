import { isSmtpAddress } from "../email/service.ts";
import { defineValidator } from "../route/validator.ts";
import { publicChallengeScenes } from "./scenes.ts";

export const challengeValidator = defineValidator((s) => {
  const scene = s.enum(publicChallengeScenes);
  const operationId = s.string().uuid();
  return {
    issue: s.discriminatedUnion("method", {
      "slider-only": s.object({
        scene,
        method: s.literal("slider-only"),
        operationId,
      }),
      slider: s.object({
        scene,
        method: s.literal("slider"),
        operationId,
      }),
      email: s.object({
        scene,
        method: s.literal("email"),
        operationId,
        email: s.string().trim().max(254).email().check(isSmtpAddress),
        verificationTicket: s.string().trim().min(1).max(180).optional(),
      }),
    }),
    refresh: s.object({
      challengeId: s.string().uuid(),
      method: s.enum(["slider-only", "slider", "email"] as const),
      operationId,
    }),
    verify: s.discriminatedUnion("method", {
      "slider-only": s.object({
        challengeId: s.string().uuid(),
        method: s.literal("slider-only"),
        responseX: s.number(),
        responseY: s.number().optional(),
        duration: s.number().optional(),
        targetType: s.string().trim().max(32).optional(),
        trail: s.array(s.tuple([s.number(), s.number()])).max(2048).optional(),
      }),
      slider: s.object({
        challengeId: s.string().uuid(),
        method: s.literal("slider"),
        responseX: s.number(),
        responseY: s.number().optional(),
      }),
      email: s.object({
        challengeId: s.string().uuid(),
        method: s.literal("email"),
        code: s.string().trim().min(6).max(6),
      }),
    }),
  };
});
