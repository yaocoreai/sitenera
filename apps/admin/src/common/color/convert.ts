import type { HsvaColor, RgbaColor, SolidValue } from './types';

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampRgba(color: RgbaColor): RgbaColor {
  return {
    r: Math.round(clamp(color.r, 0, 255)),
    g: Math.round(clamp(color.g, 0, 255)),
    b: Math.round(clamp(color.b, 0, 255)),
    a: clamp(color.a, 0, 1),
  };
}

export function rgbaEqual(a: RgbaColor, b: RgbaColor): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b && Math.abs(a.a - b.a) < 0.0005;
}

export function rgbToHsva({ r, g, b, a }: RgbaColor): HsvaColor {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;

  let h = 0;
  if (delta !== 0) {
    if (max === red) h = ((green - blue) / delta) % 6;
    else if (max === green) h = (blue - red) / delta + 2;
    else h = (red - green) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }

  const s = max === 0 ? 0 : (delta / max) * 100;
  const v = max * 100;
  return { h, s, v, a };
}

export function hsvaToRgba({ h, s, v, a }: HsvaColor): RgbaColor {
  const saturation = clamp(s, 0, 100) / 100;
  const value = clamp(v, 0, 100) / 100;
  const hue = ((h % 360) + 360) % 360;
  const c = value * saturation;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = value - c;

  let red = 0;
  let green = 0;
  let blue = 0;
  if (hue < 60) [red, green, blue] = [c, x, 0];
  else if (hue < 120) [red, green, blue] = [x, c, 0];
  else if (hue < 180) [red, green, blue] = [0, c, x];
  else if (hue < 240) [red, green, blue] = [0, x, c];
  else if (hue < 300) [red, green, blue] = [x, 0, c];
  else [red, green, blue] = [c, 0, x];

  return clampRgba({
    r: (red + m) * 255,
    g: (green + m) * 255,
    b: (blue + m) * 255,
    a,
  });
}

function toHexByte(value: number): string {
  return Math.round(clamp(value, 0, 255)).toString(16).padStart(2, '0').toUpperCase();
}

export function rgbaToHex({ r, g, b, a }: RgbaColor): string {
  const base = `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
  if (a >= 0.999) return base;
  return `${base}${toHexByte(Math.round(a * 255))}`;
}

export function parseHexColor(input: string): RgbaColor | null {
  const value = input.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]+$/.test(value)) return null;

  if (value.length === 3 || value.length === 4) {
    const [r, g, b, a = 'f'] = value.split('');
    return clampRgba({
      r: parseInt(r + r, 16),
      g: parseInt(g + g, 16),
      b: parseInt(b + b, 16),
      a: parseInt(a + a, 16) / 255,
    });
  }

  if (value.length === 6 || value.length === 8) {
    return clampRgba({
      r: parseInt(value.slice(0, 2), 16),
      g: parseInt(value.slice(2, 4), 16),
      b: parseInt(value.slice(4, 6), 16),
      a: value.length === 8 ? parseInt(value.slice(6, 8), 16) / 255 : 1,
    });
  }

  return null;
}

export function rgbaCss({ r, g, b, a }: RgbaColor): string {
  if (a >= 0.999) return `rgb(${r}, ${g}, ${b})`;
  const alpha = Number(a.toFixed(3));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export type SolidInputFormat = 'hex' | 'rgb' | 'hsl';

export function rgbToHsl({ r, g, b }: Pick<RgbaColor, 'r' | 'g' | 'b'>): {
  h: number;
  s: number;
  l: number;
} {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const l = (max + min) / 2;
  const delta = max - min;

  if (delta === 0) return { h: 0, s: 0, l: l * 100 };

  const s = delta / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === red) h = ((green - blue) / delta) % 6;
  else if (max === green) h = (blue - red) / delta + 2;
  else h = (red - green) / delta + 4;
  h *= 60;
  if (h < 0) h += 360;

  return { h, s: s * 100, l: l * 100 };
}

export function hslToRgba(h: number, s: number, l: number, a = 1): RgbaColor {
  const saturation = clamp(s, 0, 100) / 100;
  const lightness = clamp(l, 0, 100) / 100;
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lightness - c / 2;

  let red = 0;
  let green = 0;
  let blue = 0;
  if (hue < 60) [red, green, blue] = [c, x, 0];
  else if (hue < 120) [red, green, blue] = [x, c, 0];
  else if (hue < 180) [red, green, blue] = [0, c, x];
  else if (hue < 240) [red, green, blue] = [0, x, c];
  else if (hue < 300) [red, green, blue] = [x, 0, c];
  else [red, green, blue] = [c, 0, x];

  return clampRgba({
    r: (red + m) * 255,
    g: (green + m) * 255,
    b: (blue + m) * 255,
    a,
  });
}

export function hslCss({ r, g, b, a }: RgbaColor): string {
  const { h, s, l } = rgbToHsl({ r, g, b });
  const hue = Math.round(h);
  const sat = Math.round(s);
  const light = Math.round(l);
  if (a >= 0.999) return `hsl(${hue}, ${sat}%, ${light}%)`;
  return `hsla(${hue}, ${sat}%, ${light}%, ${Number(a.toFixed(3))})`;
}

const solidInputText = {
  hex: (value: RgbaColor) => rgbaToHex(value),
  rgb: (value: RgbaColor) => rgbaCss(value),
  hsl: (value: RgbaColor) => hslCss(value),
} satisfies Record<SolidInputFormat, (value: RgbaColor) => string>;

export function formatSolidInput(value: SolidValue, format: SolidInputFormat): string {
  if (value === 'transparent') return 'transparent';
  return solidInputText[format](value);
}

export function checkerboardBackground(): string {
  return 'repeating-conic-gradient(#e5e7eb 0 25%, transparent 0 50%) 50% / 8px 8px';
}

export function solidCssBackground(value: RgbaColor | 'transparent'): string {
  if (value === 'transparent') return checkerboardBackground();
  return rgbaToHex(value);
}
