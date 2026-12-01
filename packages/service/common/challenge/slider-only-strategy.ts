import type { ChallengeVerifyInput } from "./contracts.ts";
import type { SliderChallengeRecord } from "./slider-record.ts";

const sliderOnlyChallengeMinDurationMs = 450;
const sliderOnlyChallengeMaxDurationMs = 9_000;
const sliderOnlyChallengeMinTrailPoints = 6;
const sliderOnlyChallengeMinDistance = 120;
const sliderOnlyChallengeMaxVerticalDrift = 96;
const sliderOnlyChallengeMaxBacktrackCount = 2;
const sliderOnlyChallengeMinStepVariants = 3;
const sliderOnlyChallengeMaxTrailPoints = 2_048;

export function createSliderOnlyProfile() {
  return Object.freeze({
    minDurationMs: sliderOnlyChallengeMinDurationMs,
    maxDurationMs: sliderOnlyChallengeMaxDurationMs,
    minTrailPoints: sliderOnlyChallengeMinTrailPoints,
    minDistance: sliderOnlyChallengeMinDistance,
  });
}

export function verifySliderOnlyChallenge(
  challenge: SliderChallengeRecord,
  input: Extract<ChallengeVerifyInput, { method: "slider-only" | "slider" }>,
) {
  const profile = challenge.sliderOnly;
  if (!profile) return false;
  if (input.targetType && input.targetType !== "button" && input.targetType !== "slider") {
    return false;
  }
  if (
    typeof input.duration !== "number" ||
    !Number.isFinite(input.duration) ||
    input.duration < profile.minDurationMs ||
    input.duration > profile.maxDurationMs
  ) {
    return false;
  }
  if (!Array.isArray(input.trail) || input.trail.length > sliderOnlyChallengeMaxTrailPoints) return false;

  const trail = normalizeTrail(input.trail);
  if (trail.length < profile.minTrailPoints) return false;
  if (!Number.isFinite(input.responseX) || input.responseX < profile.minDistance) return false;

  const [originX, originY] = trail[0] ?? [];
  if (!Number.isFinite(originX) || !Number.isFinite(originY)) return false;
  const normalizedTrail = trail.map(([x, y]) => [x - originX!, y - originY!] as const);
  const xPoints = normalizedTrail.map(([x]) => x);
  const yPoints = normalizedTrail.map(([, y]) => y);
  const firstTrailX = xPoints[0] ?? 0;
  const finalTrailX = xPoints.at(-1) ?? 0;
  let minY = yPoints[0] ?? 0;
  let maxY = minY;
  for (const y of yPoints) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const verticalDrift = maxY - minY;
  if (
    verticalDrift > sliderOnlyChallengeMaxVerticalDrift ||
    (typeof input.responseY === "number" && Math.abs(input.responseY) > sliderOnlyChallengeMaxVerticalDrift)
  ) {
    return false;
  }

  let backtrackCount = 0;
  let positiveStepCount = 0;
  const positiveStepVariants = new Set<number>();
  for (let index = 1; index < xPoints.length; index += 1) {
    const currentX = xPoints[index] ?? 0;
    const previousX = xPoints[index - 1] ?? 0;
    const delta = currentX - previousX;
    if (delta < -2) backtrackCount += 1;
    if (delta > 0.5) {
      positiveStepCount += 1;
      positiveStepVariants.add(Math.round(delta));
    }
  }
  if (backtrackCount > sliderOnlyChallengeMaxBacktrackCount) return false;
  if (finalTrailX - firstTrailX < profile.minDistance) return false;
  if (positiveStepCount < Math.max(3, Math.floor(profile.minTrailPoints / 2))) return false;
  if (positiveStepVariants.size < sliderOnlyChallengeMinStepVariants) return false;
  return true;
}

function normalizeTrail(
  trail: readonly (readonly [number, number])[],
): readonly (readonly [number, number])[] {
  return trail
    .filter(
      (point): point is readonly [number, number] =>
        Array.isArray(point) &&
        point.length >= 2 &&
        Number.isFinite(point[0]) &&
        Number.isFinite(point[1]),
    )
    .map(([x, y]) => [Number(x), Number(y)] as const);
}
