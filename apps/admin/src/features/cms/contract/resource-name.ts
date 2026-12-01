import type { UniqueStringList } from "./value-type.ts";

export const cmsResourceNames = ["asset", "module"] as const;
export type CmsResourceName = (typeof cmsResourceNames)[number];

type ResourceNamesAreUnique = UniqueStringList<typeof cmsResourceNames> extends true ? true : never;
const resourceNamesAreUnique: ResourceNamesAreUnique = true;
void resourceNamesAreUnique;

export const cmsResourceFacts = {
  asset: { declaresReference: false },
  module: { declaresReference: true },
} as const satisfies Record<CmsResourceName, { readonly declaresReference: boolean }>;

export type CmsFixedResourceName = {
  [Name in CmsResourceName]: (typeof cmsResourceFacts)[Name]["declaresReference"] extends false ? Name : never
}[CmsResourceName];

export function cmsResourceDeclaresReference(name: string) {
  return isCmsResourceName(name) && cmsResourceFacts[name].declaresReference;
}

export function isCmsResourceName(name: string): name is CmsResourceName {
  return (cmsResourceNames as readonly string[]).includes(name);
}
