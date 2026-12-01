import type {
  ChallengeDependencies,
  ChallengeIssueInput,
  ChallengeProvider,
  ChallengeVerifyInput,
} from "./contracts.ts";
import { ChallengeInputError } from "./errors.ts";
import {
  completeSliderChallenge,
  persistSliderChallenge,
  prepareSliderChallengeRecord,
  readSliderChallenge,
  readSliderChallengeForOperation,
  readSliderReplacementForOperation,
  recordSliderFailure,
  replaceSliderChallenge,
  type SliderChallengeRecord,
} from "./slider-record.ts";
import { createSliderOnlyProfile, verifySliderOnlyChallenge } from "./slider-only-strategy.ts";

export function createChallengeProvider(dependencies: ChallengeDependencies): ChallengeProvider {
  const provider: ChallengeProvider = {
    method: "slider-only",
    async issue(input: ChallengeIssueInput) {
      if (input.method !== "slider-only") throw new ChallengeInputError();
      const existing = await readSliderChallengeForOperation(
        dependencies,
        input.operationId,
        input.scene,
        "slider-only",
      );
      if (existing) return sliderOnlyResult(existing);
      const prepared = await prepareSliderChallengeRecord(dependencies, {
        operationId: input.operationId,
        scene: input.scene,
        method: "slider-only",
        sliderOnly: createSliderOnlyProfile(),
      });
      return sliderOnlyResult(await persistSliderChallenge(dependencies, prepared));
    },
    async refresh(challengeId: string, operationId: string) {
      const recovered = await readSliderReplacementForOperation(
        dependencies,
        challengeId,
        operationId,
        "slider-only",
      );
      if (recovered) return sliderOnlyResult(recovered);
      const previous = await readSliderChallenge(dependencies, challengeId, "slider-only");
      const replacement = await prepareSliderChallengeRecord(dependencies, {
        operationId,
        scene: previous.scene,
        method: "slider-only",
        sliderOnly: createSliderOnlyProfile(),
        replace: previous,
      });
      return sliderOnlyResult(await replaceSliderChallenge(dependencies, previous, replacement));
    },
    async verify(challengeId: string, input: ChallengeVerifyInput) {
      if (input.method !== "slider-only") throw new ChallengeInputError();
      const challenge = await readSliderChallenge(dependencies, challengeId, "slider-only", true);
      if (!verifySliderOnlyChallenge(challenge, input)) {
        await recordSliderFailure(dependencies, challenge);
        throw new ChallengeInputError("Challenge failed");
      }
      return completeSliderChallenge(dependencies, challenge);
    },
  };
  return Object.freeze(provider);
}

function sliderOnlyResult(record: SliderChallengeRecord) {
  if (!record.sliderOnly) throw new ChallengeInputError("Challenge is invalid");
  return Object.freeze({
    challengeId: record.challengeId,
    scene: record.scene,
    method: "slider-only" as const,
    expiresAt: record.expiresAt,
    sliderOnly: record.sliderOnly,
  });
}
