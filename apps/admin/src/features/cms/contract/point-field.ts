import type { Point } from "./point.ts";

type PointFieldSchema = Readonly<{
  type: string;
  fields?: readonly PointFieldSchema[];
  items?: PointFieldSchema;
}>;

export function includesPointField(schema: PointFieldSchema): boolean {
  return schema.type === "point" || schema.type === "points"
    || Boolean(schema.fields?.some(includesPointField))
    || (schema.items !== undefined && includesPointField(schema.items));
}

export function samePointList(left: readonly Point[], right: readonly Point[]): boolean {
  return left.length === right.length && left.every(({ x, y }, index) => {
    const point = right[index]!;
    return x === point.x && y === point.y;
  });
}
