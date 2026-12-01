export const sliderDefaults = { min: 0, max: 100, step: 1 } as const;

const sliderStepTolerance = 1e-8;

export function isOnSliderStep(value: number, min: number, step: number) {
  const steps = (value - min) / step;
  return Number.isFinite(steps) && Math.abs(steps - Math.round(steps)) <= sliderStepTolerance;
}
