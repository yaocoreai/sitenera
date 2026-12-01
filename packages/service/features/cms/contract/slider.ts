export const cmsSliderDefaultMin = 0;
export const cmsSliderDefaultMax = 100;
export const cmsSliderDefaultStep = 1;

export type CmsSliderRange = Readonly<{ min: number; max: number; step: number }>;

const sliderStepTolerance = 1e-8;

export function cmsSliderOnStep(value: number, min: number, step: number) {
  const steps = (value - min) / step;
  return Number.isFinite(steps) && Math.abs(steps - Math.round(steps)) <= sliderStepTolerance;
}

export function cmsSliderRange(source: { min?: unknown; max?: unknown; step?: unknown } | null | undefined): CmsSliderRange | undefined {
  const record = source ?? {};
  const min = record.min === undefined ? cmsSliderDefaultMin : record.min;
  const max = record.max === undefined ? cmsSliderDefaultMax : record.max;
  const step = record.step === undefined ? cmsSliderDefaultStep : record.step;
  if (typeof min !== "number" || typeof max !== "number" || typeof step !== "number") return undefined;
  if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(step) || step <= 0 || min > max) return undefined;
  if (!cmsSliderOnStep(max, min, step)) return undefined;
  return { min, max, step };
}

export function isCmsSliderValue(value: unknown, range: CmsSliderRange): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= range.min && value <= range.max && cmsSliderOnStep(value, range.min, range.step);
}

export function isCmsSliderUnit(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= 32;
}
