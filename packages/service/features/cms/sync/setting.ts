import type { Cache } from "@platform/capability/contracts.ts";
import { CmsValidationError } from "../shared.ts";
import { issueEditorTicket } from "../theme/service.ts";
import { syncValidator } from "./validator.ts";
import { themeTranslationCatalog, type ThemeTranslationCatalog } from "../theme/content-translation.ts";
import type { ThemeInstallDefinition } from "./service.ts";

const maxSettingBytes = 2_000_000;
const settingTicketSeconds = 60;
const translationCatalogTimeoutMs = 10_000;

export async function readCurrentThemeSetting(
  input: Readonly<{
    cache: Cache;
    themeKey: string | undefined;
    allowedOrigins: readonly string[];
  }>,
  fetchImpl: typeof fetch = fetch,
): Promise<ThemeInstallDefinition> {
  return parseThemeInstallDefinition(await readCurrentSettingData(input, fetchImpl));
}

export async function readCurrentThemeTranslationCatalog(
  input: Readonly<{
    cache: Cache;
    themeKey: string | undefined;
    allowedOrigins: readonly string[];
  }>,
  fetchImpl: typeof fetch = fetch,
): Promise<ThemeTranslationCatalog> {
  const signal = AbortSignal.timeout(translationCatalogTimeoutMs);
  return themeTranslationCatalog(await readCurrentSettingData(input, fetchImpl, signal));
}

export async function readThemeSetting(
  webOrigin: string,
  ticket: string,
  allowedOrigins: readonly string[],
  fetchImpl: typeof fetch = fetch,
): Promise<ThemeInstallDefinition> {
  return parseThemeInstallDefinition(await readSettingData(webOrigin, ticket, allowedOrigins, fetchImpl));
}

async function readCurrentSettingData(
  input: Readonly<{
    cache: Cache;
    themeKey: string | undefined;
    allowedOrigins: readonly string[];
  }>,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
) {
  const webOrigin = input.allowedOrigins[0];
  if (!webOrigin) throw new CmsValidationError("Invalid web origin");
  const access = await issueEditorTicket(input.cache, input.themeKey, {
    webOrigin,
    expiresInSeconds: settingTicketSeconds,
  });
  return readSettingData(access.webOrigin, access.ticket, input.allowedOrigins, fetchImpl, signal);
}

async function readSettingData(
  webOrigin: string,
  ticket: string,
  allowedOrigins: readonly string[],
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
) {
  const origin = requireAllowedOrigin(webOrigin, allowedOrigins);
  let bytes: Uint8Array;
  try {
    const response = await fetchImpl(new URL("/_setting_", origin), {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${ticket}`,
      },
      redirect: "error",
      signal,
    });
    if (!response.ok) throw new CmsValidationError("Theme settings could not be read");
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new CmsValidationError("Theme settings could not be read");
  }
  if (bytes.byteLength > maxSettingBytes) throw new CmsValidationError("Theme settings could not be read");
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new CmsValidationError("Theme settings could not be read");
  }
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.hasOwn(body, "data")) {
    throw new CmsValidationError("Theme settings could not be read");
  }
  return (body as { data: unknown }).data;
}

function requireAllowedOrigin(webOrigin: string, allowedOrigins: readonly string[]) {
  let origin = "";
  try {
    const url = new URL(webOrigin);
    origin = url.origin;
    if (!["http:", "https:"].includes(url.protocol) || origin !== webOrigin) origin = "";
  } catch {
    origin = "";
  }
  if (!origin || !allowedOrigins.includes(origin)) throw new CmsValidationError("Invalid web origin");
  return origin;
}

export function parseThemeInstallDefinition(value: unknown): ThemeInstallDefinition {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CmsValidationError("Invalid theme settings");
  const setting = value as Record<string, unknown>;
  const input = { site: setting.site, modules: setting.modules, templates: setting.templateSeeds };
  const parsed = syncValidator.theme.safeParse(input, { abortEarly: true });
  if (parsed.success) return parsed.data;
  const issue = parsed.issues[0];
  throw new CmsValidationError(`Invalid theme setting at ${issue?.path.join(".") || "root"}: ${issue?.message ?? "Invalid value"}`);
}
