import { CmsValidationError } from "./shared.ts";

// D1 rejects strings, BLOBs, and rows at 2,000,000 bytes. Product limits leave
// room for the remaining columns and SQL/runtime overhead.
export const cmsJsonByteLimits = Object.freeze({
  valueTypeSchema: 500_000,
});

const encoder = new TextEncoder();

export function assertCmsUtf8Bytes(
  value: string,
  maximumBytes: number,
  label: string,
): string {
  if (encoder.encode(value).byteLength > maximumBytes)
    throw new CmsValidationError(`${label} exceeds ${maximumBytes} UTF-8 bytes`);
  return value;
}

export function encodeCmsJson(value: unknown, label: string): string {
  let encoded: string;
  try {
    encoded = JSON.stringify(value);
  } catch {
    throw new CmsValidationError(`${label} must be JSON serializable`);
  }
  if (encoded === undefined)
    throw new CmsValidationError(`${label} must be JSON serializable`);
  return encoded;
}

export function serializeCmsJson(
  value: unknown,
  maximumBytes: number,
  label: string,
): string {
  return assertCmsUtf8Bytes(encodeCmsJson(value, label), maximumBytes, label);
}
