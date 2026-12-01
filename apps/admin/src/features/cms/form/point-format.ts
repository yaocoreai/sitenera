import { isPoint, isPoints, roundPointCoordinate } from "../contract/point";

export function formatPointCoordinate(value: number) {
  return roundPointCoordinate(value).toFixed(2);
}

export function formatPoint(value: unknown) {
  return isPoint(value) ? `${formatPointCoordinate(value.x)}, ${formatPointCoordinate(value.y)}` : undefined;
}

export function formatPoints(value: unknown) {
  if (!isPoints(value) || !value.length) return undefined;
  return value.map(formatPoint).join(" · ");
}
