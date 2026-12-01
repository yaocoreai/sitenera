import { clamp, clampRgba, hslToRgba, parseHexColor, type SolidInputFormat } from './convert';
import type { ColorValue, GradientStop, LinearGradientValue, RgbaColor } from './types';

const DIRECTION_ANGLES: Record<string, number> = {
  'to top': 0,
  'to top right': 45,
  'to right top': 45,
  'to right': 90,
  'to bottom right': 135,
  'to right bottom': 135,
  'to bottom': 180,
  'to bottom left': 225,
  'to left bottom': 225,
  'to left': 270,
  'to top left': 315,
  'to left top': 315,
};

function splitCssList(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of input) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function parseNumberList(value: string): number[] | null {
  const parts = value.split(/[,\s/]+/).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;
  const numbers = parts.map((part) => {
    if (part.endsWith('%')) return Number.parseFloat(part) / 100;
    return Number.parseFloat(part);
  });
  if (numbers.some((item) => Number.isNaN(item))) return null;
  return numbers;
}

function parseRgbFunction(input: string): RgbaColor | null {
  const match = input.trim().match(/^rgba?\((.+)\)$/i);
  if (!match) return null;
  const numbers = parseNumberList(match[1]);
  if (!numbers) return null;
  const [r, g, b, a = 1] = numbers;
  const alpha = a > 1 ? a / 255 : a;
  return clampRgba({ r, g, b, a: alpha });
}

function parseHslFunction(input: string): RgbaColor | null {
  const match = input.trim().match(/^hsla?\((.+)\)$/i);
  if (!match) return null;
  const parts = match[1]
    .split(/[,\s/]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;

  const h = Number.parseFloat(parts[0]);
  const s = parts[1].endsWith('%') ? Number.parseFloat(parts[1]) : Number.parseFloat(parts[1]) * 100;
  const l = parts[2].endsWith('%') ? Number.parseFloat(parts[2]) : Number.parseFloat(parts[2]) * 100;
  if ([h, s, l].some((item) => Number.isNaN(item))) return null;

  let a = 1;
  if (parts[3] !== undefined) {
    const alpha = parts[3].endsWith('%')
      ? Number.parseFloat(parts[3]) / 100
      : Number.parseFloat(parts[3]);
    if (Number.isNaN(alpha)) return null;
    a = alpha > 1 ? alpha / 255 : alpha;
  }

  return hslToRgba(h, s, l, a);
}

export function parseSolidColor(input: string): RgbaColor | 'transparent' | null {
  const value = input.trim();
  if (!value) return null;
  if (value.toLowerCase() === 'transparent') return 'transparent';
  if (value.startsWith('#')) return parseHexColor(value);
  return parseRgbFunction(value) ?? parseHslFunction(value);
}

const solidInputParsers = {
  hex: (trimmed: string) => parseHexColor(trimmed.startsWith('#') ? trimmed : `#${trimmed}`) ?? parseSolidColor(trimmed),
  rgb: (trimmed: string) => parseSolidColor(trimmed),
  hsl: (trimmed: string) => parseSolidColor(trimmed),
} satisfies Record<SolidInputFormat, (trimmed: string) => RgbaColor | 'transparent' | null>;

export function parseSolidInput(format: SolidInputFormat, input: string) {
  return solidInputParsers[format](input.trim());
}

function parseAngle(token: string): number | null {
  const value = token.trim().toLowerCase();
  if (Object.hasOwn(DIRECTION_ANGLES, value)) return DIRECTION_ANGLES[value];
  if (value.endsWith('deg')) {
    const amount = Number.parseFloat(value);
    return Number.isNaN(amount) ? null : ((amount % 360) + 360) % 360;
  }
  if (value.endsWith('turn')) {
    const amount = Number.parseFloat(value);
    return Number.isNaN(amount) ? null : (((amount * 360) % 360) + 360) % 360;
  }
  if (value.endsWith('rad')) {
    const amount = Number.parseFloat(value);
    return Number.isNaN(amount) ? null : ((((amount * 180) / Math.PI) % 360) + 360) % 360;
  }
  return null;
}

function parseOffset(token: string | undefined): number | null {
  if (!token) return null;
  const value = token.trim();
  if (value.endsWith('%')) {
    const amount = Number.parseFloat(value);
    return Number.isNaN(amount) ? null : clamp(amount, 0, 100);
  }
  const amount = Number.parseFloat(value);
  if (Number.isNaN(amount)) return null;
  if (amount >= 0 && amount <= 1) return amount * 100;
  return clamp(amount, 0, 100);
}

function createStopId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `stop-${Math.random().toString(36).slice(2, 10)}`;
}

function parseGradientStop(token: string, index: number, total: number): GradientStop | null {
  const trimmed = token.trim();
  if (!trimmed) return null;

  const colorMatch = trimmed.match(/^(#[0-9a-fA-F]+|rgba?\([^)]+\)|transparent)(?:\s+(.+))?$/i);
  if (!colorMatch) return null;

  const solid = parseSolidColor(colorMatch[1]);
  if (!solid || solid === 'transparent') {
    if (solid === 'transparent') {
      return {
        id: createStopId(),
        offset: parseOffset(colorMatch[2]) ?? (total <= 1 ? 0 : (index / (total - 1)) * 100),
        color: { r: 0, g: 0, b: 0, a: 0 },
      };
    }
    return null;
  }

  return {
    id: createStopId(),
    offset: parseOffset(colorMatch[2]) ?? (total <= 1 ? 0 : (index / (total - 1)) * 100),
    color: solid,
  };
}

export function parseLinearGradient(input: string): LinearGradientValue | null {
  const match = input.trim().match(/^linear-gradient\((.+)\)$/i);
  if (!match) return null;

  const parts = splitCssList(match[1]);
  if (parts.length < 2) return null;

  let angle = 180;
  let stopTokens = parts;
  const maybeAngle = parseAngle(parts[0]);
  if (maybeAngle !== null) {
    angle = maybeAngle;
    stopTokens = parts.slice(1);
  }

  if (stopTokens.length < 2) return null;
  const stops = stopTokens
    .map((token, index) => parseGradientStop(token, index, stopTokens.length))
    .filter((stop): stop is GradientStop => stop !== null);

  if (stops.length < 2) return null;
  return {
    kind: 'linear',
    angle,
    stops: stops
      .map((stop) => ({ ...stop, offset: clamp(stop.offset, 0, 100) }))
      .sort((left, right) => left.offset - right.offset),
  };
}

export function parseColorValue(input: string): ColorValue | null {
  const value = input.trim();
  if (!value) return null;

  const solid = parseSolidColor(value);
  if (solid === 'transparent') return { kind: 'transparent' };
  if (solid) return { kind: 'solid', color: solid };

  const gradient = parseLinearGradient(value);
  if (gradient) return { kind: 'gradient', gradient };

  return { kind: 'raw', css: value };
}

export function isBalancedLinearGradientCss(value: string): boolean {
  const trimmed = value.trim();
  if (!/^linear-gradient\(/i.test(trimmed) || !trimmed.endsWith(")")) return false;
  let depth = 0;
  for (const ch of trimmed) {
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}
