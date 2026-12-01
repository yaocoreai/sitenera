import type { CmsModuleKind } from "../../contract/module-kind.ts";

const siteModuleTypeRank = { page: 0, model: 1 } as const satisfies Record<CmsModuleKind, number>;

export function sortSiteModules<T extends { type: CmsModuleKind; sortOrder: number; key: string }>(
  modules: readonly T[],
): T[] {
  return [...modules].sort((left, right) => {
    const typeOrder = siteModuleTypeRank[left.type] - siteModuleTypeRank[right.type];
    if (typeOrder !== 0) return typeOrder;
    const order = left.sortOrder - right.sortOrder;
    if (order !== 0) return order;
    return left.key.localeCompare(right.key);
  });
}
