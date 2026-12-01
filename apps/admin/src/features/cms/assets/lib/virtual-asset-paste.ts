export type VirtualDirectoryNode = {
  id: string;
  parentId?: string | null;
};

export function planVirtualAssetPaste(input: {
  mode: "copy" | "move";
  directoryIds: readonly string[];
  selectedRoots: readonly VirtualDirectoryNode[];
  directories: readonly VirtualDirectoryNode[];
  searching: boolean;
  sourceDirectoryId?: string;
  targetDirectoryId?: string;
}): { skip: true } | { skip: false; directoryIds?: string[] } {
  const covered = coveredDirectoryIds(input.selectedRoots, input.directories);
  if (input.directoryIds.some((id) => covered.has(id))) return { skip: true };
  if (input.mode === "copy") return { skip: false };
  const memberships = new Set(input.directoryIds);
  if (input.searching) {
    const scope = searchScopeDirectoryIds(input.sourceDirectoryId, input.directories);
    if (!scope) memberships.clear();
    else for (const id of scope) memberships.delete(id);
  } else if (input.sourceDirectoryId) {
    memberships.delete(input.sourceDirectoryId);
  }
  if (input.targetDirectoryId) memberships.add(input.targetDirectoryId);
  return { skip: false, directoryIds: [...memberships] };
}

function coveredDirectoryIds(
  roots: readonly VirtualDirectoryNode[],
  directories: readonly VirtualDirectoryNode[],
) {
  const covered = new Set(roots.map((root) => root.id));
  for (const directory of directories) {
    if (roots.some((root) => isDirectoryUnder(directory, root.id, directories))) {
      covered.add(directory.id);
    }
  }
  return covered;
}

function searchScopeDirectoryIds(
  sourceDirectoryId: string | undefined,
  directories: readonly VirtualDirectoryNode[],
) {
  if (!sourceDirectoryId) return null;
  const scope = new Set<string>([sourceDirectoryId]);
  for (const directory of directories) {
    if (isDirectoryUnder(directory, sourceDirectoryId, directories)) scope.add(directory.id);
  }
  return scope;
}

function isDirectoryUnder(
  candidate: VirtualDirectoryNode,
  rootId: string,
  directories: readonly VirtualDirectoryNode[],
) {
  if (candidate.id === rootId) return true;
  const byId = new Map(directories.map((directory) => [directory.id, directory]));
  let parentId = candidate.parentId ?? null;
  const seen = new Set<string>();
  while (parentId && !seen.has(parentId)) {
    if (parentId === rootId) return true;
    seen.add(parentId);
    parentId = byId.get(parentId)?.parentId ?? null;
  }
  return false;
}
