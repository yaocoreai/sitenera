import { checkerboardBackground, rgbaToHex, solidCssBackground } from './convert';
import type { ColorValue, LinearGradientValue, RgbaColor, SolidValue } from './types';

export function serializeSolid(value: SolidValue): string {
  if (value === 'transparent') return 'transparent';
  return rgbaToHex(value);
}

export function serializeLinearGradient(gradient: LinearGradientValue): string {
  const stops = [...gradient.stops]
    .sort((left, right) => left.offset - right.offset)
    .map((stop) => `${rgbaToHex(stop.color)} ${roundOffset(stop.offset)}%`)
    .join(', ');
  return `linear-gradient(${roundAngle(gradient.angle)}deg, ${stops})`;
}

const colorSerializers = {
  transparent: () => 'transparent',
  solid: (value: ColorValue) => value.kind === 'solid' ? serializeSolid(value.color) : '',
  gradient: (value: ColorValue) => value.kind === 'gradient' ? serializeLinearGradient(value.gradient) : '',
  raw: (value: ColorValue) => value.kind === 'raw' ? value.css : '',
} satisfies Record<ColorValue['kind'], (value: ColorValue) => string>;

const colorBackgrounds = {
  transparent: () => checkerboardBackground(),
  solid: (value: ColorValue) => value.kind === 'solid' ? solidCssBackground(value.color) : undefined,
  gradient: (value: ColorValue) => value.kind === 'gradient' ? serializeLinearGradient(value.gradient) : undefined,
  raw: (value: ColorValue) => value.kind === 'raw' ? value.css : undefined,
} satisfies Record<ColorValue['kind'], (value: ColorValue) => string | undefined>;

export function serializeColorValue(value: ColorValue): string {
  return colorSerializers[value.kind](value);
}

export function colorValueBackground(value: ColorValue): string | undefined {
  return colorBackgrounds[value.kind](value);
}

export function serializeRgba(color: RgbaColor): string {
  return serializeSolid(color);
}

function roundAngle(angle: number): number {
  return Math.round((((angle % 360) + 360) % 360) * 100) / 100;
}

function roundOffset(offset: number): number {
  return Math.round(offset * 100) / 100;
}
