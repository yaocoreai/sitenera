import type { SliderChallengeProps } from "@admin/common/ui/slider-challenge";
import { msg } from "@admin/common/i18n";

export const LOGIN_VERIFICATION_MODE = "embed" as const;

export const LOGIN_VERIFICATION_BG_SIZE = Object.freeze({
  width: 320,
  height: 160,
});

export const LOGIN_VERIFICATION_PUZZLE_SIZE = Object.freeze({
  width: 60,
  left: 0,
});

export const LOGIN_VERIFICATION_TIP_TEXT = Object.freeze({
  default: msg("Slide to complete the puzzle"),
  loading: msg("Loading verification…"),
  verifying: msg("Verifying…"),
  success: msg("Verified"),
  error: msg("Verification failed. Try again."),
  errors: msg("Too many failures. Click to retry."),
  loadFailed: msg("Verification could not be prepared. Click to retry."),
}) satisfies NonNullable<SliderChallengeProps["tipText"]>;
