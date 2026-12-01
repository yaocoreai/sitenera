export type RgbaColor = {
  r: number;
  g: number;
  b: number;
  a: number;
};

export type HsvaColor = {
  h: number;
  s: number;
  v: number;
  a: number;
};

export type SolidValue = RgbaColor | 'transparent';

export type GradientStop = {
  id: string;
  offset: number;
  color: RgbaColor;
};

export type LinearGradientValue = {
  kind: 'linear';
  angle: number;
  stops: GradientStop[];
};

export type ColorValue =
  | { kind: 'transparent' }
  | { kind: 'solid'; color: RgbaColor }
  | { kind: 'gradient'; gradient: LinearGradientValue }
  | { kind: 'raw'; css: string };
