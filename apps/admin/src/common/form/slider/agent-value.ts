import { z } from "zod";
import { getNumberProp } from "../form-control-utils.ts";
import { isOnSliderStep, sliderDefaults } from "./range.ts";

export function sliderAgentValue(props: Record<string, unknown> | undefined) {
  const min = getNumberProp(props, "min") ?? sliderDefaults.min;
  const max = getNumberProp(props, "max") ?? sliderDefaults.max;
  const step = getNumberProp(props, "step") ?? sliderDefaults.step;
  if (![min, max, step].every(Number.isFinite) || min > max || step <= 0) return false;
  return z.number().min(min).max(max)
    .refine((value) => isOnSliderStep(value, min, step))
    .describe(`Slider value in steps of ${step} starting at ${min}.`);
}
