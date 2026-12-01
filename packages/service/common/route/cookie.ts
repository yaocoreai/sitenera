import type { ServiceMode } from "../app/context.ts";

const cookieNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const sameSiteValues = new Map<NonNullable<CookieOptions["sameSite"]>, string>([
  ["lax", "Lax"],
  ["strict", "Strict"],
  ["none", "None"],
]);

export type CookieOptions = Readonly<{
  maxAge?: number;
  path?: string;
  domain?: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "lax" | "strict" | "none";
}>;

export type RequestCookies = Readonly<{
  get(name: string): string | undefined;
  set(name: string, value: string, options?: CookieOptions): void;
  clear(name: string, options?: Pick<CookieOptions, "path" | "domain">): void;
}>;

export type RequestCookieBag = Readonly<{
  cookie: RequestCookies;
  applyTo(headers: Headers): void;
}>;

export function createRequestCookies(
  requestHeaders: Headers,
  mode: ServiceMode,
): RequestCookieBag {
  let parsed: ReadonlyMap<string, string> | undefined;
  const outgoing = new Map<string, string>();
  const defaultSecure = mode === "production";

  const cookie: RequestCookies = Object.freeze({
    get(name: string): string | undefined {
      assertCookieName(name);
      parsed ??= parseCookieHeader(requestHeaders.get("cookie"));
      return parsed.get(name);
    },
    set(name: string, value: string, options?: CookieOptions): void {
      assertCookieName(name);
      if (typeof value !== "string") {
        throw new TypeError(`Invalid cookie value: ${name}`);
      }
      const line = serializeSetCookie(name, encodeURIComponent(value), {
        path: options?.path ?? "/",
        ...(options?.domain === undefined ? {} : { domain: options.domain }),
        ...(options?.maxAge === undefined ? {} : { maxAge: options.maxAge }),
        httpOnly: options?.httpOnly ?? true,
        secure: options?.secure ?? defaultSecure,
        sameSite: options?.sameSite ?? "lax",
      });
      outgoing.delete(name);
      outgoing.set(name, line);
    },
    clear(name: string, options?: Pick<CookieOptions, "path" | "domain">): void {
      assertCookieName(name);
      const line = serializeSetCookie(name, "", {
        path: options?.path ?? "/",
        ...(options?.domain === undefined ? {} : { domain: options.domain }),
        maxAge: 0,
        expires: "Thu, 01 Jan 1970 00:00:00 GMT",
        httpOnly: true,
        secure: defaultSecure,
        sameSite: "lax",
      });
      outgoing.delete(name);
      outgoing.set(name, line);
    },
  });

  return Object.freeze({
    cookie,
    applyTo(headers: Headers) {
      headers.delete("set-cookie");
      for (const value of outgoing.values()) {
        headers.append("set-cookie", value);
      }
    },
  });
}

function parseCookieHeader(header: string | null): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  if (!header) return result;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;
    const name = trimmed.slice(0, eqIndex).trim();
    if (!cookieNamePattern.test(name) || result.has(name)) continue;
    let rawValue = trimmed.slice(eqIndex + 1).trim();
    if (rawValue.length >= 2 && rawValue.startsWith('"') && rawValue.endsWith('"')) {
      rawValue = rawValue.slice(1, -1);
    }
    try {
      result.set(name, decodeURIComponent(rawValue));
    } catch {
      result.set(name, rawValue);
    }
  }
  return result;
}

function serializeSetCookie(
  name: string,
  encodedValue: string,
  options: Readonly<{
    path: string;
    domain?: string;
    maxAge?: number;
    expires?: string;
    httpOnly: boolean;
    secure: boolean;
    sameSite: "lax" | "strict" | "none";
  }>,
): string {
  const path = assertCookieAttribute(options.path, "cookie path");
  if (!path.startsWith("/")) {
    throw new TypeError(`Cookie path must start with '/': ${name}`);
  }
  const attributes = [`${name}=${encodedValue}`];
  if (options.maxAge !== undefined) {
    if (!Number.isSafeInteger(options.maxAge) || options.maxAge < 0) {
      throw new TypeError(`Invalid cookie maxAge: ${name}`);
    }
    attributes.push(`Max-Age=${options.maxAge}`);
  }
  if (options.expires !== undefined) {
    attributes.push(`Expires=${options.expires}`);
  }
  attributes.push(`Path=${path}`);
  if (options.domain !== undefined) {
    const domain = assertCookieAttribute(options.domain, "cookie domain");
    if (/\s/.test(domain)) throw new TypeError(`Invalid cookie domain: ${name}`);
    attributes.push(`Domain=${domain}`);
  }
  if (options.httpOnly) attributes.push("HttpOnly");
  if (options.secure) attributes.push("Secure");
  const sameSite = sameSiteValues.get(options.sameSite);
  if (!sameSite) throw new TypeError(`Invalid cookie sameSite: ${name}`);
  attributes.push(`SameSite=${sameSite}`);
  return attributes.join("; ");
}

function assertCookieName(name: string) {
  if (typeof name !== "string" || !cookieNamePattern.test(name)) {
    throw new TypeError(`Invalid cookie name: ${String(name)}`);
  }
}

function assertCookieAttribute(value: string, label: string): string {
  if (typeof value !== "string" || !value.trim() || /[;\r\n]/.test(value)) {
    throw new TypeError(`Invalid ${label}`);
  }
  return value.trim();
}
