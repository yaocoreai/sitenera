import { publishedAppForm } from "../form/published-app-form.ts";
import { cmsAssetTypes, cmsLinkAssetType, cmsStoredAssetTypes, type CmsAssetType, type CmsStoredAssetType } from "./asset-type.ts";
import { cmsModuleReferencePattern, moduleKeyPattern } from "./manifest-rules.ts";
import { cmsResourceNames, type CmsResourceName } from "./resource-name.ts";

export { cmsModuleReferencePattern };
export { cmsAssetTypes, cmsLinkAssetType, cmsStoredAssetTypes, type CmsAssetType, type CmsStoredAssetType };

export type CmsAssetReference = `asset.${CmsStoredAssetType}`;

export const cmsAssetReferenceValues: readonly `asset.${CmsAssetType}`[] = cmsAssetTypes.map(assetReferenceValue);
export const cmsStoredAssetReferenceValues: readonly CmsAssetReference[] = cmsStoredAssetTypes.map(assetReferenceValue);

function assetReferenceValue<const T extends CmsStoredAssetType>(kind: T): `asset.${T}` {
  return `asset.${kind}`;
}

export type CmsResourceRef =
  | Readonly<{ reference: CmsAssetReference; id: string }>
  | Readonly<{ reference: `module.${string}`; id: string }>;

export type ParsedCmsReference =
  | Readonly<{ kind: "asset"; assetType: CmsStoredAssetType; reference: CmsAssetReference }>
  | Readonly<{ kind: "module"; moduleKey: string; reference: `module.${string}` }>
  | Readonly<{ kind: "resource"; resource: string; reference: string }>;

type BuiltinReferenceKinds = Exclude<ParsedCmsReference["kind"], "resource">;
type ReferenceKindsCoverResources = [BuiltinReferenceKinds] extends [CmsResourceName]
  ? [CmsResourceName] extends [BuiltinReferenceKinds] ? true : never
  : never;
const referenceKindsCoverResources: ReferenceKindsCoverResources = true;
void referenceKindsCoverResources;

const assetReferenceSet = new Set<string>(cmsStoredAssetReferenceValues);

export function formatModuleReference(moduleKey: string): `module.${string}` {
  if (!moduleKeyPattern.test(moduleKey)) {
    throw new Error(`Invalid CMS module key for reference: ${moduleKey}`);
  }
  return `module.${moduleKey}`;
}

export function formatAssetReference<const T extends CmsStoredAssetType>(assetType: T): `asset.${T}` {
  return `asset.${assetType}`;
}

export function isCmsAssetType(value: string): value is CmsAssetType {
  return (cmsAssetTypes as readonly string[]).includes(value);
}

export function isCmsStoredAssetType(value: string): value is CmsStoredAssetType {
  return (cmsStoredAssetTypes as readonly string[]).includes(value);
}



const cmsReferenceParsers = {
  asset(reference: string): ParsedCmsReference | undefined {
    if (!assetReferenceSet.has(reference)) return undefined;
    const assetType = reference.slice("asset.".length);
    if (!isCmsStoredAssetType(assetType)) return undefined;
    return { kind: "asset", assetType, reference: `asset.${assetType}` };
  },
  module(reference: string): ParsedCmsReference | undefined {
    if (!reference.startsWith("module.")) return undefined;
    const moduleKey = reference.slice("module.".length);
    if (!moduleKeyPattern.test(moduleKey)) return undefined;
    return { kind: "module", moduleKey, reference: reference as `module.${string}` };
  },
} satisfies Record<CmsResourceName, (reference: string) => ParsedCmsReference | undefined>;

export function parseCmsReference(reference: string): ParsedCmsReference | undefined {
  for (const kind of cmsResourceNames) {
    const parsed = cmsReferenceParsers[kind](reference);
    if (parsed) return parsed;
  }
  if (publishedAppForm().columnResourceLabels.has(reference)) {
    return { kind: "resource", resource: reference, reference };
  }
  return undefined;
}

export function isCmsResourceRef(value: unknown): value is CmsResourceRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id) return false;
  if (typeof record.reference !== "string") return false;
  if (Object.keys(record).some((key) => key !== "id" && key !== "reference")) return false;
  return Boolean(parseCmsReference(record.reference));
}

function cmsResourceKind(value: unknown): ParsedCmsReference["kind"] | undefined {
  if (!isCmsResourceRef(value)) return undefined;
  return parseCmsReference(value.reference)?.kind;
}

export function isCmsAssetRef(value: unknown): value is Readonly<{ reference: CmsAssetReference; id: string }> {
  return cmsResourceKind(value) === "asset";
}


export function isCmsLinkAssetRef(value: unknown): value is Readonly<{ reference: ReturnType<typeof formatAssetReference<typeof cmsLinkAssetType>>; id: string }> {
  if (!isCmsResourceRef(value)) return false;
  const parsed = parseCmsReference(value.reference);
  return parsed?.kind === "asset" && parsed.assetType === cmsLinkAssetType;
}

export function isCmsModuleRef(value: unknown): value is Readonly<{ reference: `module.${string}`; id: string }> {
  return cmsResourceKind(value) === "module";
}

const assetReferenceKinds = {
  asset: true,
  module: false,
  resource: false,
} satisfies Record<ParsedCmsReference["kind"], boolean>;

export function cmsReferenceIsAsset(reference: string): boolean {
  const parsed = parseCmsReference(reference);
  return parsed ? assetReferenceKinds[parsed.kind] : false;
}

export function cmsDeclaredModuleReference(declared: string): string | undefined {
  const direct = parseCmsReference(declared);
  if (direct?.kind === "module") return direct.reference;
  const prefixed = parseCmsReference(`module.${declared}`);
  return prefixed?.kind === "module" ? prefixed.reference : undefined;
}

export function cmsResourceReferenceFits(value: unknown, reference: string): boolean {
  return isCmsResourceRef(value) && value.reference === reference;
}

export function cmsModuleReferenceFits(value: unknown, declared: string | undefined): boolean {
  if (!isCmsModuleRef(value)) return false;
  const moduleKey = declared?.trim();
  if (!moduleKey) return true;
  return cmsDeclaredModuleReference(moduleKey) === value.reference;
}

const storedLinkRoles = {
  asset: "asset",
  module: "module",
  resource: "none",
} as const satisfies Record<ParsedCmsReference["kind"], "asset" | "module" | "none">;

export type CmsStoredLinkRole = (typeof storedLinkRoles)[ParsedCmsReference["kind"]];

export function cmsStoredLinkRole(reference: string): CmsStoredLinkRole {
  const parsed = parseCmsReference(reference);
  return parsed ? storedLinkRoles[parsed.kind] : "none";
}
