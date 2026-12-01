export const cmsPriceFractionDigits = 2;
const cmsPriceScale = 10 ** cmsPriceFractionDigits;

export function cmsPriceDecimalPlaces(value: number): number {
  const text = Object.is(value, -0) ? "0" : value.toString();
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) return cmsPriceFractionDigits + 1;
  const fraction = match[3]?.length ?? 0;
  const exponent = match[4] ? Number(match[4]) : 0;
  return Math.max(0, fraction - exponent);
}

export function isCmsPriceAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && cmsPriceDecimalPlaces(value) <= cmsPriceFractionDigits && Number.isSafeInteger(Math.round(value * cmsPriceScale));
}

export function roundCmsPriceAmount(value: number) {
  return Math.round(value * cmsPriceScale) / cmsPriceScale;
}
