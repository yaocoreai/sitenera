import { canonicalPolicyRedirects, cmsCanonicalPolicy } from "../contract/canonical-policy.ts";
import { isCmsRedirectStatusCode } from "../contract/redirect-status.ts";
import { isDomainHost, normalizeDomainHost } from "../domain-host.ts";
import { parseDomainTemplate, readSavedDomainTemplate } from "../domain-template.ts";
import { CmsValidationError, text } from "../shared.ts";
import type { DomainDocument } from "../site/document.ts";

const localePattern = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;

export function normalizeDomain(input: Record<string, unknown>, locales: readonly string[], current?: DomainDocument) {
  const host = normalizeDomainHost(text(input.host, "domain.host", 255)!);
  if (!isDomainHost(host)) throw new CmsValidationError("Invalid domain host");
  const canonicalPolicy = input.canonicalPolicy === undefined || input.canonicalPolicy === null
    ? "independent"
    : cmsCanonicalPolicy(input.canonicalPolicy) ?? invalid("Invalid canonicalPolicy");
  const defaultLocale = optionalLocale(input.defaultLocale, locales);
  if (input.recoveryEnabled !== undefined && typeof input.recoveryEnabled !== "boolean") throw new CmsValidationError("Invalid recovery switch");
  const recoveryEnabled = input.recoveryEnabled === true;
  if (canonicalPolicyRedirects(canonicalPolicy)) {
    const redirectTo = text(input.redirectTo, "redirectTo", 2_048)!;
    const target = current?.redirectTo === redirectTo ? readSavedDomainTemplate(redirectTo) : parseDomainTemplate(redirectTo);
    if (target.host === host) throw new CmsValidationError("Redirect target cannot use the same host");
    const redirectStatusCode = isCmsRedirectStatusCode(input.redirectStatusCode)
      ? input.redirectStatusCode
      : invalid("Invalid redirectStatusCode");
    if (recoveryEnabled) throw new CmsValidationError("Alias domains cannot enable recovery");
    return { host, defaultLocale, canonicalPolicy, redirectTo, redirectStatusCode, recoveryEnabled };
  }
  if (input.redirectStatusCode != null) throw new CmsValidationError("Independent domains cannot set redirectStatusCode");
  if (recoveryEnabled) {
    if (!current?.redirectTo || !(current.recoveryEnabled || current.canonicalPolicy === "alias" && current.redirectStatusCode === 301)) {
      throw new CmsValidationError("Recovery requires a saved 301 alias");
    }
    if (input.redirectTo !== undefined && input.redirectTo !== current.redirectTo) throw new CmsValidationError("Recovery must retain the saved redirect target");
    return { host, defaultLocale, canonicalPolicy, redirectTo: current.redirectTo, redirectStatusCode: null, recoveryEnabled };
  }
  if (input.redirectTo) throw new CmsValidationError("Independent domains cannot set redirectTo");
  return { host, defaultLocale, canonicalPolicy, redirectTo: null, redirectStatusCode: null, recoveryEnabled };
}

function optionalLocale(value: unknown, locales: readonly string[]) {
  if (value === undefined || value === null || value === "") return null;
  const result = text(value, "locale", 35)!.toLowerCase();
  if (!localePattern.test(result)) throw new CmsValidationError("Invalid locale");
  if (!locales.includes(result)) throw new CmsValidationError("Domain locale must be supported by the site");
  return result;
}

function invalid(message: string): never {
  throw new CmsValidationError(message);
}

export function settleDomains(previous: readonly DomainDocument[], proposed: readonly DomainDocument[], site: { defaultLocale: string; localeRouting: string }, now: string) {
  const oldByHost = new Map(previous.map(item => [item.host, item]));
  const byId = new Map(proposed.map(item => [item.id, item]));
  const items = proposed.map(item => {
    if (!item.recoveryEnabled || !item.redirectTo) return item;
    const before = previous.find(old => old.id === item.id);
    const host = readSavedDomainTemplate(item.redirectTo).host;
    const oldTarget = oldByHost.get(host);
    if (!before) return item;
    if (!oldTarget) throw new CmsValidationError("Recovery requires another independent domain without recovery");
    const target = byId.get(oldTarget.id);
    const revision = before.revision + 1;
    if (!target || target.canonicalPolicy === "alias") {
      if (!before.recoveryEnabled) throw new CmsValidationError("Recovery requires another independent domain without recovery");
      return { ...item, recoveryEnabled: false, redirectTo: null, revision, updatedAt: now };
    }
    if (target.host === host) return item;
    const redirectTo = item.redirectTo.replace(/^(https?:\/\/)[^/{$]+/i, (_, scheme) => scheme + target.host);
    return { ...item, redirectTo, revision, updatedAt: now };
  });
  const byHost = new Map(items.map(item => [item.host, item]));
  if (byHost.size !== items.length || byId.size !== items.length) throw new CmsValidationError("Duplicate domain host");
  for (const item of items) {
    if (!item.redirectTo) continue;
    const template = readSavedDomainTemplate(item.redirectTo);
    if (item.redirectTo.length > 2048) throw new CmsValidationError("Invalid redirect location");
    if (item.recoveryEnabled) {
      const target = byHost.get(template.host);
      if (!target || target.id === item.id || target.canonicalPolicy !== "independent" || target.recoveryEnabled) throw new CmsValidationError("Recovery requires another independent domain without recovery");
      if (site.localeRouting === "path" && template.prefix === "/" + (target.defaultLocale ?? site.defaultLocale)) throw new CmsValidationError("Recovery prefix conflicts with the target locale");
    } else {
      const seen = new Set([item.host]);
      let cursor = byHost.get(template.host);
      while (cursor?.canonicalPolicy === "alias" && cursor.redirectTo) {
        if (seen.has(cursor.host)) throw new CmsValidationError("Alias redirects form a cycle");
        seen.add(cursor.host);
        cursor = byHost.get(readSavedDomainTemplate(cursor.redirectTo).host);
      }
    }
  }
  return items;
}
