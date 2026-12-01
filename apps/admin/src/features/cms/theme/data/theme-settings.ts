import { SERVICE_ORIGIN } from "@admin/api/http/origin";
import { t } from "@admin/common/i18n";
import { getWebEditorTicket } from "./editor-ticket";

const compatibleCacheLimit = 16;
const compatibleResults = new Map<string, Record<string, unknown>>();
const compatiblePending = new Map<string, Promise<Record<string, unknown>>>();

async function themeSettingTicket() {
  const access = await getWebEditorTicket(SERVICE_ORIGIN);
  if (
    access.webOrigin !== SERVICE_ORIGIN ||
    !access.permissions.includes("setting")
  ) {
    throw new Error(t("Service returned an invalid Theme settings ticket."));
  }
  return access.ticket;
}

export async function readThemeSettings<T>() {
  const headers = new Headers({ authorization: `Bearer ${await themeSettingTicket()}` });
  const response = await fetch(new URL("/_setting_", SERVICE_ORIGIN), {
    method: "GET",
    headers,
  });
  if (!response.ok) {
    throw new Error(t("Unable to read the Theme settings ({status})", { status: response.status }));
  }
  const body = await response.json() as unknown;
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    !Object.hasOwn(body, "data")
  ) {
    throw new Error(t("Invalid Theme settings response."));
  }
  return (body as { data: T }).data;
}

export async function compatibleThemeContent(type: "layout" | "template" | "section", key: string, content: Record<string, unknown>) {
  const cacheKey = `${type}\0${key}\0${JSON.stringify(content)}`;
  const cached = compatibleResults.get(cacheKey);
  if (cached) return structuredClone(cached);
  const current = compatiblePending.get(cacheKey);
  if (current) return current.then((value) => structuredClone(value));
  const request = requestCompatibleThemeContent(type, key, content).then((value) => {
    rememberCompatible(cacheKey, value);
    return value;
  }).finally(() => {
    if (compatiblePending.get(cacheKey) === request) compatiblePending.delete(cacheKey);
  });
  compatiblePending.set(cacheKey, request);
  return request.then((value) => structuredClone(value));
}

async function requestCompatibleThemeContent(type: "layout" | "template" | "section", key: string, content: Record<string, unknown>) {
  const headers = new Headers({
    authorization: `Bearer ${await themeSettingTicket()}`,
    "content-type": "application/json",
  });
  const response = await fetch(new URL("/_setting_", SERVICE_ORIGIN), {
    method: "POST",
    headers,
    body: JSON.stringify({ type, key, content }),
  });
  if (!response.ok) {
    throw new Error(t("Unable to read the Theme settings ({status})", { status: response.status }));
  }
  const body = await response.json() as unknown;
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.hasOwn(body, "data")) {
    throw new Error(t("Invalid Theme settings response."));
  }
  const data = (body as { data: unknown }).data;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(t("Invalid Theme settings response."));
  }
  return data as Record<string, unknown>;
}

function rememberCompatible(cacheKey: string, value: Record<string, unknown>) {
  compatibleResults.delete(cacheKey);
  compatibleResults.set(cacheKey, value);
  while (compatibleResults.size > compatibleCacheLimit) {
    const oldest = compatibleResults.keys().next().value;
    if (oldest === undefined) break;
    compatibleResults.delete(oldest);
  }
}
