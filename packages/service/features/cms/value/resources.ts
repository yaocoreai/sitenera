import { moduleKeyPattern } from "@service/features/cms/contract/manifest-rules.ts";
import { cmsInstalledResource, cmsInstalledResources } from "../type-registry.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { FieldValueReference } from "../field/structured-references.ts";
import {
  cmsDeclaredModuleReference,
  cmsStoredAssetReferenceValues,
  formatAssetReference,
  isCmsAssetRef,
  isCmsAssetType,
  isCmsModuleRef,
  isCmsStoredAssetType,
  parseCmsReference,
  type CmsStoredAssetType,
  type ParsedCmsReference,
} from "./resource-ref.ts";
import type { CmsResourceName } from "@service/features/cms/contract/resource-name.ts";

export type { CmsResourceName };

export type PublicAssetRefs = Partial<Record<CmsStoredAssetType, JsonValue[]>>;

type PublicRefBuckets = {
  asset: PublicAssetRefs;
  module: Record<string, JsonValue[]>;
};
type PublicRefsCoverResources = [keyof PublicRefBuckets] extends [CmsResourceName]
  ? [CmsResourceName] extends [keyof PublicRefBuckets] ? true : never
  : never;
const publicRefsCoverResources: PublicRefsCoverResources = true;
void publicRefsCoverResources;

export type PublicRefs = Partial<PublicRefBuckets> & Record<string, JsonValue[] | PublicAssetRefs | Record<string, JsonValue[]> | undefined>;

export function placeResourceList(refs: PublicRefs, name: string, record: JsonValue) {
  const lists = refs as Record<string, JsonValue[] | undefined>;
  (lists[name] ??= []).push(record);
}

export type CmsStoredRef = Readonly<{ reference: string; id: string }>;

export type CmsResourceRefInput = Readonly<{
  id: string;
  fieldType: string;
  itemType?: string | null;
  moduleKey?: string | null;
}>;

export type CmsResourceDescriptor = Readonly<{
  name: string;
  matches(reference: string): boolean;
  toRef(input: CmsResourceRefInput): CmsStoredRef | null;
  place(refs: PublicRefs, reference: string, record: JsonValue): void;
  valueReference(item: unknown, path: string): FieldValueReference | null;
  parse(reference: string): ParsedCmsReference | undefined;
  probes: Readonly<{ hit: readonly string[]; miss: readonly string[] }>;
}>;


export const assetResource: CmsResourceDescriptor = {
  name: "asset",
  matches: (reference) => (cmsStoredAssetReferenceValues as readonly string[]).includes(reference),
  parse(reference) {
    if (!(cmsStoredAssetReferenceValues as readonly string[]).includes(reference)) return undefined;
    const assetType = reference.slice("asset.".length);
    if (!isCmsStoredAssetType(assetType)) return undefined;
    return { kind: "asset" as const, assetType, reference: `asset.${assetType}` as const };
  },
  toRef({ id, fieldType, itemType }) {
    const kind = itemType || fieldType;
    if (!id || !isCmsAssetType(kind)) return null;
    return { reference: formatAssetReference(kind), id };
  },
  place(refs, reference, record) {
    const parsed = parseCmsReference(reference);
    if (parsed?.kind !== "asset") return;
    const asset = refs.asset ??= {};
    (asset[parsed.assetType] ??= []).push(record);
  },
  valueReference(item, path) {
    if (!isCmsAssetRef(item)) return null;
    const parsed = parseCmsReference(item.reference);
    if (parsed?.kind !== "asset" || !isCmsAssetType(parsed.assetType)) return null;
    return { path, resourceType: parsed.assetType, resourceId: item.id, referenceKey: item.reference };
  },
  probes: { hit: cmsStoredAssetReferenceValues, miss: ["asset", "asset.images"] },
};

export const moduleResource: CmsResourceDescriptor = {
  name: "module",
  matches: (reference) => reference.startsWith("module.") && parseCmsReference(reference)?.kind === "module",
  parse(reference) {
    if (!reference.startsWith("module.")) return undefined;
    const moduleKey = reference.slice("module.".length);
    if (!moduleKeyPattern.test(moduleKey)) return undefined;
    return { kind: "module" as const, moduleKey, reference: reference as `module.${string}` };
  },
  toRef({ id, moduleKey }) {
    if (!id || !moduleKey) return null;
    const reference = cmsDeclaredModuleReference(moduleKey);
    if (!reference) return null;
    return { reference, id };
  },
  place(refs, reference, record) {
    const parsed = parseCmsReference(reference);
    if (parsed?.kind !== "module") return;
    const modules = refs.module ??= {};
    (modules[parsed.moduleKey] ??= []).push(record);
  },
  valueReference(item, path) {
    if (!isCmsModuleRef(item)) return null;
    return { path, resourceType: "module", resourceId: item.id, referenceKey: item.reference };
  },
  probes: { hit: ["module.post"], miss: ["module"] },
};

export function cmsResources(): readonly CmsResourceDescriptor[] {
  return cmsInstalledResources();
}

export function cmsResource(name: string): CmsResourceDescriptor {
  return cmsInstalledResource(name);
}
