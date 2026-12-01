import { cmsPriceFractionDigits, isCmsPriceAmount, roundCmsPriceAmount } from "../contract/price.ts";

/** Major-unit amount with at most 2 decimal places. Currency is not stored. */
export const PRICE_FRACTION_DIGITS = cmsPriceFractionDigits;
export const MAJOR_AMOUNT_PATTERN = /^-?\d*(\.\d{0,2})?$/;

export function readPriceAmount(value: unknown): number | undefined {
  if (!isCmsPriceAmount(value)) return undefined;
  const amount = roundCmsPriceAmount(value);
  return Number.isFinite(amount) ? amount : undefined;
}

export function formatPriceAmount(amount: number): string {
  return amount.toFixed(PRICE_FRACTION_DIGITS);
}

export function parsePriceAmount(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!MAJOR_AMOUNT_PATTERN.test(trimmed)) return undefined;
  if (trimmed === "" || trimmed === "-" || trimmed === "." || trimmed === "-.") return undefined;
  return readPriceAmount(Number(trimmed));
}

