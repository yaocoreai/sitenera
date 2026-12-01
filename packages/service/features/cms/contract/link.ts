import { cmsStoredLinkRole } from "./resource-ref.ts";
import type { CmsAssetReference } from "./resource-ref.ts";

const storedLinkKeys = new Set(["reference", "id", "target"]);

export const cmsLinkTargets = ["_self", "_blank"] as const;
export type CmsLinkTarget = (typeof cmsLinkTargets)[number];

export function isCmsLinkTarget(value: unknown): value is CmsLinkTarget {
  return typeof value === "string" && (cmsLinkTargets as readonly string[]).includes(value);
}

export type CmsLinkStored = Readonly<{
  target: CmsLinkTarget;
  reference: CmsAssetReference | `module.${string}`;
  id: string;
}>;

export type CmsLinkHrefStored = Readonly<{
  target: CmsLinkTarget;
  href: string;
}>;

export type CmsLinkValue = CmsLinkStored | CmsLinkHrefStored;

const storedHrefKeys = new Set(["href", "target"]);

export function isCmsDirectLinkHref(value: string) {
  const href = value.trim();
  if (href !== value || !href || href.length > 2048 || /[\u0000-\u001f\u007f]/.test(href)) return false;
  return href.startsWith("#") || /^javascript:/i.test(href);
}

export function isCmsLinkHrefStored(value: unknown): value is CmsLinkHrefStored {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const link = value as Record<string, unknown>;
  return Object.keys(link).every((key) => storedHrefKeys.has(key))
    && isCmsLinkTarget(link.target)
    && typeof link.href === "string"
    && isCmsDirectLinkHref(link.href);
}

export function isCmsLinkValue(value: unknown): value is CmsLinkValue {
  return isCmsLinkStored(value) || isCmsLinkHrefStored(value);
}

export function isCmsLinkStored(value: unknown): value is CmsLinkStored {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const link = value as Record<string, unknown>;
  if (Object.keys(link).some((key) => !storedLinkKeys.has(key))) return false;
  if (!isCmsLinkTarget(link.target)) return false;
  if (typeof link.id !== "string" || !link.id) return false;
  if (typeof link.reference !== "string") return false;
  return cmsStoredLinkRole(link.reference) !== "none";
}
