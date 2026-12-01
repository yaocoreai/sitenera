import { isDomainHost, normalizeDomainHost } from "./domain-host.ts";
import { hasHeaderBreak } from "./public-path.ts";
import { CmsValidationError } from "./shared.ts";

const marker = "${path}";

export function canonicalDomainPath(path: string) {
  return path.toLowerCase().replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/";
}

export function parseDomainTemplate(value: string) {
  const variable = value.endsWith(marker);
  const base = variable ? value.slice(0, -marker.length) : value;
  const match = /^(https?):\/\/([^/]+)(\/.*)?$/i.exec(base);
  if (!match || /[\\?#{}\s]/.test(base) || hasHeaderBreak(base) || /[:@%]/.test(match[2])) {
    throw new CmsValidationError("Enter an absolute HTTP(S) URL without credentials, port, query or fragment");
  }
  let url: URL;
  try { url = new URL(base); } catch { throw new CmsValidationError("Enter an absolute HTTP(S) URL"); }
  const host = normalizeDomainHost(url.hostname);
  if (!isDomainHost(host)) throw new CmsValidationError("Invalid redirect host");
  const prefix = canonicalDomainPath(url.pathname);
  const origin = url.protocol + "//" + host;
  if (origin.length + prefix.length > 2048) throw new CmsValidationError("Invalid redirect location");
  return { origin, host, prefix, variable };
}

/** Older site documents can hold a fixed anchor. Preserve it when resolving a saved redirect. */
export function readSavedDomainTemplate(value: string) {
  const index = value.indexOf("#");
  if (index < 0) return { ...parseDomainTemplate(value), fragment: "" };
  const template = parseDomainTemplate(value.slice(0, index));
  if (template.variable || value.length > 2048 || !/^#[^\s{}\\#]+$/u.test(value.slice(index)) || hasHeaderBreak(value)) {
    throw new CmsValidationError("Invalid saved redirect fragment");
  }
  return { ...template, fragment: new URL(value).hash };
}

export function domainQuery(search: string | undefined, restoring: boolean) {
  const raw = search?.replace(/^\?/, "") ?? "";
  if (!raw || hasHeaderBreak(raw)) return "";
  return raw.split("&").filter(part => {
    const encoded = part.split("=", 1)[0];
    let name: string;
    try { name = decodeURIComponent(encoded); } catch { name = encoded; }
    return name !== "ticket" && !(restoring && name === "restore");
  }).join("&");
}

export function expandDomainTemplate(value: string, path: string, search?: string) {
  const template = readSavedDomainTemplate(value);
  const suffix = template.variable ? canonicalDomainPath(path) : "/";
  const pathname = (template.prefix === "/" ? "" : template.prefix) + (suffix === "/" ? "" : suffix);
  const query = template.variable ? domainQuery(search, false) : "";
  const url = new URL(template.origin);
  url.pathname = pathname || "/";
  const location = url.href + (query ? "?" + query : "") + template.fragment;
  if (location.length > 2048 || new URL(location).hostname !== template.host) throw new CmsValidationError("Invalid redirect location");
  return location;
}

export function reverseDomainTemplate(value: string, path: string) {
  const { prefix, variable } = readSavedDomainTemplate(value);
  const arrived = canonicalDomainPath(path);
  if (!variable) return arrived === prefix ? arrived : undefined;
  if (prefix === "/") return arrived;
  if (arrived === prefix) return "/";
  return arrived.startsWith(prefix + "/") ? arrived.slice(prefix.length) : undefined;
}
