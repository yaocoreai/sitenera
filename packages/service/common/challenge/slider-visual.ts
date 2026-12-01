import { sliderBitmapUrls } from "./slider-bitmap.ts";

export const sliderChallengeBackgroundSize = Object.freeze({
  width: 320,
  height: 160,
});
export const sliderChallengePuzzleSize = Object.freeze({
  width: 60,
  height: 60,
});
export const sliderChallengeTolerance = 6;

export function createSliderPresentation(input: Readonly<{
  seed: string;
  puzzleX: number;
  puzzleY: number;
}>) {
  const images = sliderBitmapUrls({
    seed: input.seed,
    puzzleX: input.puzzleX,
    puzzleY: input.puzzleY,
    width: sliderChallengeBackgroundSize.width,
    height: sliderChallengeBackgroundSize.height,
    pieceWidth: sliderChallengePuzzleSize.width,
    pieceHeight: sliderChallengePuzzleSize.height,
  });
  return Object.freeze({
    bgUrl: images.bgUrl,
    puzzleUrl: images.puzzleUrl,
    bgSize: sliderChallengeBackgroundSize,
    puzzleSize: sliderChallengePuzzleSize,
    tolerance: sliderChallengeTolerance,
  });
}
