import type { CmsAssetDirectory } from "./asset";

export const createCmsAssetDirectoryPathMap = (
  directories: readonly CmsAssetDirectory[],
) => {
  const byId = new Map(directories.map((item) => [item.id, item]));
  return new Map(directories.map((item) => [item.id, readPath(byId, item.id)]));
};

export const createCmsAssetDirectoryDescendantIds = (
  directories: readonly CmsAssetDirectory[],
  ancestorId: string,
) => {
  const children = new Map<string, string[]>();
  for (const item of directories) {
    if (!item.parentId) continue;
    const siblings = children.get(item.parentId) ?? [];
    siblings.push(item.id);
    children.set(item.parentId, siblings);
  }
  const descendants = new Set<string>();
  const pending = [...(children.get(ancestorId) ?? [])];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (descendants.has(id)) continue;
    descendants.add(id);
    pending.push(...(children.get(id) ?? []));
  }
  return descendants;
};

const readPath = (byId: ReadonlyMap<string, CmsAssetDirectory>, id: string) => {
  const names: string[] = [];
  const visited = new Set<string>();
  let cursor: string | null | undefined = id;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const item = byId.get(cursor);
    if (!item) break;
    names.unshift(item.name);
    cursor = item.parentId;
  }
  return names.join(" / ");
};
