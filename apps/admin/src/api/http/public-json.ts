import { notifyUnauthorized } from "./lifecycle";
import { SERVICE_ORIGIN } from "./origin";
import { msg } from "@admin/common/i18n";

export async function readPublicJson<T>(path: string): Promise<T> {
  const signal = AbortSignal.timeout(20_000);
  const headers = new Headers({ accept: "application/json" });
  headers.set("x-request-id", crypto.randomUUID());
  let response: Response;
  let text: string;
  try {
    response = await fetch(new URL(`/_/${path}`, SERVICE_ORIGIN), {
      credentials: "include",
      headers,
      signal,
    });
    text = await response.text();
  } catch {
    if (signal.reason?.name === "TimeoutError") {
      throw new Error(msg("The service took too long to respond."));
    }
    throw new Error(msg("The service could not be reached."));
  }
  if (!text) {
    if (response.ok) return undefined as T;
    throw new Error(msg("Request failed."));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(msg("The service returned an invalid response."));
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(msg("The service returned an invalid response."));
  }
  const record = parsed as { data?: T; error?: { message?: unknown } | null };
  if (!response.ok || record.error) {
    const message = record.error && typeof record.error.message === "string" ? record.error.message : msg("Request failed.");
    if (response.status === 401) notifyUnauthorized(new Error(message));
    throw new Error(message);
  }
  return record.data as T;
}
