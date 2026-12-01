import { ChallengeInputError, ChallengeTicketError } from "./errors.ts";

export function boundedScene(value: unknown) {
  return boundedText(value, "scene", 128, new ChallengeInputError("Invalid scene"));
}

export function boundedText(value: unknown, field: string, maximum: number, error: Error) {
  if (typeof value !== "string") throw error;
  const result = value.trim();
  if (!result || result.length > maximum) throw error;
  return result;
}

export function uuid(value: string) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  ) {
    throw new ChallengeInputError("Invalid identifier");
  }
  return value.toLowerCase();
}

export function randomBetween(minimum: number, maximum: number) {
  const span = maximum - minimum + 1;
  const values = new Uint32Array(1);
  const limit = Math.floor(0x1_0000_0000 / span) * span;
  do crypto.getRandomValues(values);
  while (values[0]! >= limit);
  return minimum + (values[0]! % span);
}

export async function deterministicUuid(value: string) {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  ).slice(0, 16);
  digest[6] = (digest[6]! & 0x0f) | 0x50;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function ticketScene(value: unknown) {
  return boundedText(value, "scene", 128, new ChallengeTicketError("Invalid scene"));
}
