import { roundPointCoordinate, type Point } from "../contract/point";

export const center: Point = { x: 50, y: 50 };

export function pointFromOffset(x: number, y: number, area: { width: number; height: number }, origin: Point = { x: 0, y: 0 }): Point {
  return {
    x: x === 0 ? origin.x : boundedPercent(origin.x + x / area.width * 100),
    y: y === 0 ? origin.y : boundedPercent(origin.y + y / area.height * 100),
  };
}

function boundedPercent(value: number) {
  return roundPointCoordinate(Math.max(0, Math.min(100, value)));
}

export function nextPoint(points: readonly Point[], area?: { width: number; height: number }): Point {
  if (!points.length) return center;
  const { width, height } = area ?? { width: 1, height: 1 };
  let next = center;
  let best = -1;
  for (const candidate of pointGrid(8)) {
    let nearest = Infinity;
    for (const point of points) {
      const dx = (candidate.x - point.x) * width;
      const dy = (candidate.y - point.y) * height;
      nearest = Math.min(nearest, dx * dx + dy * dy);
      if (nearest <= best) break;
    }
    if (nearest > best) {
      best = nearest;
      next = candidate;
    }
  }
  if (best > 0) return next;

  const occupied = new Set(points.map(pointKey));
  const divisions = Math.max(9, Math.ceil(Math.sqrt(points.length + 1)) + 1);
  for (const candidate of pointGrid(divisions)) {
    if (!occupied.has(pointKey(candidate))) return candidate;
  }
  return next;
}

function* pointGrid(divisions: number): Generator<Point> {
  const values = Array.from({ length: divisions - 1 }, (_, index) => roundPointCoordinate((index + 1) / divisions * 100));
  for (const y of values) {
    for (const x of values) yield { x, y };
  }
}

function pointKey(point: Point) {
  return `${point.x}:${point.y}`;
}
