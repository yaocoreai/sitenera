export type Point = Readonly<{ x: number; y: number }>;

function isCoordinate(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 100;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isPoint(value: unknown): value is Point {
  return isRecord(value) && Object.keys(value).length === 2
    && Object.hasOwn(value, "x") && Object.hasOwn(value, "y")
    && isCoordinate(value.x) && isCoordinate(value.y);
}

export function isPoints(value: unknown): value is Point[] {
  if (!Array.isArray(value)) return false;
  for (const point of value) {
    if (!isPoint(point)) return false;
  }
  return true;
}

type PointListLimits = Readonly<{ required?: boolean; minItems?: number; maxItems?: number }>;

function minimumPointCount(limits: PointListLimits) {
  return Math.max(limits.required ? 1 : 0, limits.minItems ?? 0);
}

export function pointListLimitsValid(limits: PointListLimits): boolean {
  const { minItems = 0, maxItems } = limits;
  return Number.isSafeInteger(minItems) && minItems >= 0
    && (maxItems === undefined || (Number.isSafeInteger(maxItems) && maxItems >= minimumPointCount(limits)));
}

export function pointListCountValid(count: number, limits: PointListLimits): boolean {
  return count >= minimumPointCount(limits) && count <= (limits.maxItems ?? Infinity);
}

type PointDefaultSchema = PointListLimits & Readonly<{
  type: string;
  key?: string;
  id?: string;
  fields?: readonly PointDefaultSchema[];
  items?: PointDefaultSchema;
}>;

export function validatePointDefaults(schema: PointDefaultSchema, value: unknown, path: string): void {
  if (value === undefined) return;
  if (schema.type === "point" || schema.type === "points") {
    const valid = value === null && typeof (schema.key ?? schema.id) === "string" && !schema.required
      || (schema.type === "point" ? isPoint(value) : isPoints(value) && pointListCountValid(value.length, schema));
    if (!valid) throw new Error(`Invalid ${schema.type} default: ${path}`);
  } else if (schema.type === "object") {
    validateDefaultFields(schema.fields, value, path);
  } else if (Array.isArray(value)) {
    if (schema.type === "array" && schema.items) {
      const item = schema.items;
      value.forEach((entry, index) => validatePointDefaults(item, entry, `${path}.${index}`));
    } else if (schema.type === "tree" && schema.fields?.length) {
      value.forEach((entry, index) => {
        const itemPath = `${path}.${index}`;
        validateDefaultFields(schema.fields, entry, itemPath);
        if (isRecord(entry)) validatePointDefaults(schema, entry.children, `${itemPath}.children`);
      });
    }
  }
}

function validateDefaultFields(fields: readonly PointDefaultSchema[] | undefined, value: unknown, path: string) {
  if (!isRecord(value)) return;
  for (const field of fields ?? []) {
    const key = field.key ?? field.id;
    if (typeof key === "string" && Object.hasOwn(value, key)) validatePointDefaults(field, value[key], `${path}.${key}`);
  }
}

export function roundPointCoordinate(value: number): number {
  const [mantissa, exponent = "0"] = value.toString().split("e");
  return Math.round(Number(`${mantissa}e${Number(exponent) + 2}`)) / 100;
}

export function normalizePointValue<T>(value: T): T | Point {
  if (!isPoint(value)) return value;
  const x = roundPointCoordinate(value.x);
  const y = roundPointCoordinate(value.y);
  return x === value.x && y === value.y ? value : { x, y };
}

export function normalizePointsValue<T>(value: T): T | Point[] {
  if (!isPoints(value)) return value;
  let points: Point[] | undefined;
  for (let index = 0; index < value.length; index++) {
    const previous = value[index]!;
    const point = normalizePointValue(previous);
    if (point !== previous) (points ??= value.slice())[index] = point;
  }
  return points ?? value;
}

const pointAreaPattern = /^((?:\d*\.)?\d+)\s*[:/]\s*((?:\d*\.)?\d+)$/;

export function pointAreaRatio(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const parts = pointAreaPattern.exec(value.trim());
  if (!parts) return undefined;
  const width = Number(parts[1]);
  const height = Number(parts[2]);
  const ratio = width / height;
  return Number.isFinite(width) && Number.isFinite(height) && Number.isFinite(ratio) && ratio > 0
    ? ratio
    : undefined;
}

export function isPointArea(value: unknown): value is string {
  return pointAreaRatio(value) !== undefined;
}
