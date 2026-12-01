import { clamp, clampRgba, rgbaEqual } from './convert';
import type { ColorValue, GradientStop, LinearGradientValue, RgbaColor, SolidValue } from './types';

export const DEFAULT_SOLID_PRESETS: string[] = [
  'transparent',
  '#000000',
  '#ffffff',
  '#ff0000',
  '#00ff00',
  '#0000ff',
  '#ffff00',
  '#00ffff',
  '#ff00ff',
  '#c0c0c0',
  '#808080',
  '#800000',
  '#808000',
  '#008000',
  '#800080',
  '#008080',
  '#000080',
  '#e11d48',
  '#f97316',
  '#f59e0b',
  '#84cc16',
  '#22c55e',
  '#14b8a6',
  '#06b6d4',
  '#0ea5e9',
  '#3b82f6',
  '#6366f1',
  '#8b5cf6',
];

export const DEFAULT_GRADIENT_PRESETS: string[] = [
  'linear-gradient(90deg, #ff7e5f 0%, #feb47b 100%)',
  'linear-gradient(90deg, #6a11cb 0%, #2575fc 100%)',
  'linear-gradient(90deg, #243949 0%, #517fa4 100%)',
  'linear-gradient(90deg, #f857a6 0%, #ff5858 100%)',
  'linear-gradient(90deg, #a18cd1 0%, #fbc2eb 100%)',
  'linear-gradient(90deg, #84fab0 0%, #8fd3f4 100%)',
  'linear-gradient(90deg, #ffc3a0 0%, #ffafbd 100%)',
  'linear-gradient(90deg, #fccb90 0%, #d57eeb 100%)',
  'linear-gradient(135deg, #4facfe 0%, #00f2fe 100%)',
  'linear-gradient(90deg, #43e97b 0%, #38f9d7 100%)',
  'linear-gradient(90deg, #fa709a 0%, #fee140 100%)',
  'linear-gradient(90deg, #30cfd0 0%, #330867 100%)',
];

export const MIN_GRADIENT_STOPS = 2;
export const MAX_GRADIENT_STOPS = 5;

function createStopId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `stop-${Math.random().toString(36).slice(2, 10)}`;
}

export function createGradientStop(offset: number, color: RgbaColor): GradientStop {
  return {
    id: createStopId(),
    offset: clamp(offset, 0, 100),
    color: clampRgba(color),
  };
}

export function defaultSolidColor(): RgbaColor {
  return { r: 0, g: 0, b: 0, a: 1 };
}

const colorSolids = {
  transparent: (): SolidValue => 'transparent',
  solid: (value: ColorValue): SolidValue => value.kind === 'solid' ? value.color : defaultSolidColor(),
  gradient: (value: ColorValue): SolidValue => value.kind === 'gradient' ? value.gradient.stops[0]?.color ?? defaultSolidColor() : defaultSolidColor(),
  raw: (): SolidValue => defaultSolidColor(),
} satisfies Record<ColorValue['kind'], (value: ColorValue) => SolidValue>;

export function colorValueToSolid(value: ColorValue | null): SolidValue {
  return value ? colorSolids[value.kind](value) : defaultSolidColor();
}

export function solidToGradient(solid: SolidValue): LinearGradientValue {
  const start = solid === 'transparent' ? { r: 0, g: 0, b: 0, a: 0 } : solid;
  const end =
    solid === 'transparent'
      ? { r: 255, g: 255, b: 255, a: 0 }
      : clampRgba({
          r: Math.min(255, start.r + 80),
          g: Math.min(255, start.g + 80),
          b: Math.min(255, start.b + 80),
          a: start.a,
        });

  return {
    kind: 'linear',
    angle: 90,
    stops: [createGradientStop(0, start), createGradientStop(100, end)],
  };
}

const colorGradients = {
  gradient: (value: ColorValue) => value.kind === 'gradient' ? value.gradient : solidToGradient(defaultSolidColor()),
  transparent: () => solidToGradient('transparent'),
  solid: (value: ColorValue) => value.kind === 'solid' ? solidToGradient(value.color) : solidToGradient(defaultSolidColor()),
  raw: () => solidToGradient(defaultSolidColor()),
} satisfies Record<ColorValue['kind'], (value: ColorValue) => LinearGradientValue>;

export function colorValueToGradient(value: ColorValue | null): LinearGradientValue {
  return value ? colorGradients[value.kind](value) : solidToGradient(defaultSolidColor());
}

export function sortGradientStops(stops: readonly GradientStop[]): GradientStop[] {
  return [...stops].sort((left, right) => left.offset - right.offset);
}

export function updateGradientStopColor(
  gradient: LinearGradientValue,
  stopId: string,
  color: RgbaColor,
): LinearGradientValue {
  return {
    ...gradient,
    stops: gradient.stops.map((stop) =>
      stop.id === stopId ? { ...stop, color: clampRgba(color) } : stop,
    ),
  };
}

export function updateGradientStopOffset(
  gradient: LinearGradientValue,
  stopId: string,
  offset: number,
): LinearGradientValue {
  return {
    ...gradient,
    stops: sortGradientStops(
      gradient.stops.map((stop) =>
        stop.id === stopId ? { ...stop, offset: clamp(offset, 0, 100) } : stop,
      ),
    ),
  };
}

export function addGradientStop(gradient: LinearGradientValue): LinearGradientValue {
  if (gradient.stops.length >= MAX_GRADIENT_STOPS) return gradient;
  const sorted = sortGradientStops(gradient.stops);
  let insertOffset = 50;
  let insertColor = sorted[0]?.color ?? defaultSolidColor();

  for (let index = 0; index < sorted.length - 1; index += 1) {
    const left = sorted[index];
    const right = sorted[index + 1];
    const gap = right.offset - left.offset;
    if (gap > 8) {
      insertOffset = left.offset + gap / 2;
      insertColor = {
        r: Math.round((left.color.r + right.color.r) / 2),
        g: Math.round((left.color.g + right.color.g) / 2),
        b: Math.round((left.color.b + right.color.b) / 2),
        a: (left.color.a + right.color.a) / 2,
      };
      break;
    }
  }

  return {
    ...gradient,
    stops: sortGradientStops([...sorted, createGradientStop(insertOffset, insertColor)]),
  };
}

export function removeGradientStop(
  gradient: LinearGradientValue,
  stopId: string,
): LinearGradientValue {
  if (gradient.stops.length <= MIN_GRADIENT_STOPS) return gradient;
  return {
    ...gradient,
    stops: gradient.stops.filter((stop) => stop.id !== stopId),
  };
}

export function solidValuesEqual(left: SolidValue, right: SolidValue): boolean {
  if (left === 'transparent' || right === 'transparent') return left === right;
  return rgbaEqual(left, right);
}
