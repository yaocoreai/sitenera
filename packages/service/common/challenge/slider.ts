import type {
  ChallengeDependencies,
  ChallengeIssueInput,
  ChallengeProvider,
  ChallengeVerifyInput,
} from "./contracts.ts";
import { ChallengeInputError } from "./errors.ts";
import { randomBetween } from "./text.ts";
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
import {
  createSliderPresentation,
  sliderChallengeBackgroundSize,
  sliderChallengePuzzleSize,
  sliderChallengeTolerance,
} from "./slider-visual.ts";

export function createChallengeProvider(dependencies: ChallengeDependencies): ChallengeProvider {
  const prepare = async (scene: string, operationId: string, replace?: SliderChallengeRecord) => {
    const seed = crypto.randomUUID();
    return prepareSliderChallengeRecord(dependencies, {
      operationId,
      scene,
      method: "slider",
      slider: Object.freeze({
        seed,
        solutionX: randomBetween(
          24,
          sliderChallengeBackgroundSize.width - sliderChallengePuzzleSize.width - 24,
        ),
        solutionY: randomBetween(
          20,
          sliderChallengeBackgroundSize.height - sliderChallengePuzzleSize.height - 20,
        ),
        tolerance: sliderChallengeTolerance,
      }),
      ...(replace ? { replace } : {}),
    });
  };
  const provider: ChallengeProvider = {
    method: "slider",
    async issue(input: ChallengeIssueInput) {
      if (input.method !== "slider") throw new ChallengeInputError();
      const existing = await readSliderChallengeForOperation(
        dependencies,
        input.operationId,
        input.scene,
        "slider",
      );
      if (existing) return sliderResult(existing);
      return sliderResult(await persistSliderChallenge(dependencies, await prepare(input.scene, input.operationId)));
    },
    async refresh(challengeId: string, operationId: string) {
      const recovered = await readSliderReplacementForOperation(
        dependencies,
        challengeId,
        operationId,
        "slider",
      );
      if (recovered) return sliderResult(recovered);
      const previous = await readSliderChallenge(dependencies, challengeId, "slider");
      return sliderResult(
        await replaceSliderChallenge(
          dependencies,
          previous,
          await prepare(previous.scene, operationId, previous),
        ),
      );
    },
    async verify(challengeId: string, input: ChallengeVerifyInput) {
      if (input.method !== "slider") throw new ChallengeInputError();
      const challenge = await readSliderChallenge(dependencies, challengeId, "slider", true);
      const secret = challenge.slider;
      const invalid =
        !secret ||
        !Number.isFinite(input.responseX) ||
        Math.abs(input.responseX - secret.solutionX) > secret.tolerance ||
        (input.responseY !== undefined && Math.abs(input.responseY) > sliderChallengeBackgroundSize.height);
      if (invalid) {
        await recordSliderFailure(dependencies, challenge);
        throw new ChallengeInputError("Challenge failed");
      }
      return completeSliderChallenge(dependencies, challenge);
    },
  };
  return Object.freeze(provider);
}

function sliderResult(record: SliderChallengeRecord) {
  const secret = record.slider;
  if (!secret) throw new ChallengeInputError("Challenge is invalid");
  return Object.freeze({
    challengeId: record.challengeId,
    scene: record.scene,
    method: "slider" as const,
    expiresAt: record.expiresAt,
    slider: createSliderPresentation({
      seed: secret.seed,
      puzzleX: secret.solutionX,
      puzzleY: secret.solutionY,
    }),
  });
}
