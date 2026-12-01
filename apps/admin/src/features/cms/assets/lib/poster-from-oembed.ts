import { assetProviderHostsRemoteFile } from "../../contract/asset-driver.ts";
import { HttpError } from "@admin/api/http/error";
import { cmsBrowserAssetKindRole } from "./asset-kind.ts";
import {
  missingYoutubePosterTargets,
  providerPosterSourceUrl,
  type YoutubePosterTarget,
} from "./poster-card.ts";
import {
  canonicalPosterResourceUrl,
  chooseExistingPoster,
  findRootDirectoryId,
  isProviderPosterUrl,
  looseProviderPosters,
  posterDirectoryName,
  posterDuplicateExtras,
  posterLookupKeyword,
  posterLooseKeywords,
  type PosterCandidate,
} from "./poster-directory";
import { cmsApi } from "@admin/api/modules/cms";

// Third-party embeds have no internal image Asset to point `posterExtensionId` at, so an
// oEmbed thumbnail can only become a poster by registering it as a "remote-url" image
// resource first. Posters are filed in a root folder named after the provider. An existing
// image with the same URL is reused, and earlier unfiled provider thumbnails are moved into
// that folder. This requires an active "remote-url" Asset source; provisioning a Source stays
// an explicit Admin action.
const posterAttachInflight = new Set<string>();
const posterAttachAttempted = new Set<string>();
const posterResolveJobs = new Map<string, Promise<string | undefined>>();

export function resolveOEmbedPosterExtensionId(
  siteId: string,
  thumbnailUrl: string,
  providerKey: string,
  options?: { fileLoose?: boolean },
): Promise<string | undefined> {
  const resourceUrl = canonicalPosterResourceUrl(thumbnailUrl);
  if (!resourceUrl) return Promise.resolve(undefined);
  const key = `${siteId}\0${resourceUrl}`;
  const current = posterResolveJobs.get(key);
  if (current) return current;
  const job = resolvePosterExtension(siteId, resourceUrl, providerKey, options).finally(() => {
    if (posterResolveJobs.get(key) === job) posterResolveJobs.delete(key);
  });
  posterResolveJobs.set(key, job);
  return job;
}

async function resolvePosterExtension(
  siteId: string,
  thumbnailUrl: string,
  providerKey: string,
  options?: { fileLoose?: boolean },
): Promise<string | undefined> {
  try {
    const sources = (await cmsApi.asset.source.list({ siteId: siteId, status: "active" })) as any[];
    const remoteSource = sources.find((source) => assetProviderHostsRemoteFile(source.providerKey ?? ""));
    if (!remoteSource) return undefined;
    const resourceUrl = canonicalPosterResourceUrl(thumbnailUrl);
    if (!resourceUrl) return undefined;
    const directoryId = await ensurePosterDirectory(
      remoteSource.id,
      posterDirectoryName(providerKey),
    );
    if (directoryId && options?.fileLoose !== false) {
      try {
        const pending = await collectLoosePosters(remoteSource.id, providerKey);
        await moveLoosePosters(pending, directoryId);
      } catch {
        // Moving older thumbnails must not drop the poster for this import.
      }
    }
    const existingId = await reusePoster(
      remoteSource.id,
      resourceUrl,
      directoryId,
    );
    if (existingId) return existingId;
    const created = await cmsApi.asset.extension.create({ sourceId: remoteSource.id,
      resourceId: resourceUrl,
      type: "image",
      directoryIds: directoryId ? [directoryId] : [],
      status: "active",
    });
    return created.extensionId ?? undefined;
  } catch {
    return undefined;
  }
}

export async function attachMissingProviderPosters(
  siteId: string,
  providerKey: string,
  items: readonly YoutubePosterTarget[],
) {
  const missing = missingYoutubePosterTargets(items).filter((item) => {
    const id = item.extensionId!;
    if (posterAttachAttempted.has(id) || posterAttachInflight.has(id)) return false;
    posterAttachAttempted.add(id);
    posterAttachInflight.add(id);
    return true;
  });
  if (!missing.length) return 0;
  let updated = 0;
  try {
    for (const item of missing) {
      const thumbnail = providerPosterSourceUrl(providerKey, item.resourceId!);
      if (!thumbnail) {
        posterAttachAttempted.delete(item.extensionId!);
        continue;
      }
      const posterExtensionId = await resolveOEmbedPosterExtensionId(
        siteId,
        thumbnail,
        providerKey,
        { fileLoose: false },
      );
      if (!posterExtensionId) {
        posterAttachAttempted.delete(item.extensionId!);
        continue;
      }
      try {
        await cmsApi.asset.extension.update({ extensionId: item.extensionId!,
          expectedRevision: item.revision,
          posterExtensionId,
        });
        updated += 1;
      } catch {
        posterAttachAttempted.delete(item.extensionId!);
        // The poster image can still be reused if this video update lost the revision race.
      }
    }
    return updated;
  } finally {
    for (const item of missing) posterAttachInflight.delete(item.extensionId!);
  }
}

const providerFolderJobs = new Map<string, Promise<number>>();

/** Move unfiled provider thumbnails into the provider folder once per site. */
export function ensureProviderPosterFolder(siteId: string, providerKey: string) {
  const folderName = posterDirectoryName(providerKey);
  if (!folderName) return Promise.resolve(0);
  const key = `${siteId}:${providerKey}`;
  const existing = providerFolderJobs.get(key);
  if (existing) return existing.then(() => 0);
  const job = fileProviderPosterFolder(siteId, providerKey, folderName)
    .then((result) => {
      if (!result?.settled) providerFolderJobs.delete(key);
      return result?.moved ?? 0;
    })
    .catch(() => {
      providerFolderJobs.delete(key);
      return 0;
    });
  providerFolderJobs.set(key, job);
  return job;
}

async function fileProviderPosterFolder(
  siteId: string,
  providerKey: string,
  folderName: string,
): Promise<{ moved: number; settled: boolean } | null> {
  const sources = (await cmsApi.asset.source.list({ siteId: siteId, status: "active" })) as Array<{
    id: string;
    providerKey?: string;
  }>;
  const remoteSource = sources.find((source) => assetProviderHostsRemoteFile(source.providerKey ?? ""));
  if (!remoteSource) return null;
  const pending = await collectLoosePosters(remoteSource.id, providerKey);
  let directoryId = await findPosterDirectory(remoteSource.id, folderName);
  let moved = 0;
  let settled = true;
  if (pending.length) {
    directoryId = directoryId ?? (await ensurePosterDirectory(remoteSource.id, folderName));
    if (!directoryId) settled = false;
    else {
      const filed = await moveLoosePosters(pending, directoryId);
      moved += filed.moved;
      settled = settled && filed.settled;
    }
  }
  if (!directoryId) return { moved, settled };
  const collapsed = await collapseDuplicatePosters(
    sources,
    remoteSource.id,
    providerKey,
    directoryId,
  );
  return { moved: moved + collapsed.removed, settled: settled && collapsed.settled };
}

async function ensurePosterDirectory(sourceId: string, name: string) {
  const folderName = name.trim();
  if (!folderName) return undefined;
  const existing = await findPosterDirectory(sourceId, folderName);
  if (existing) return existing;
  try {
    const created = await cmsApi.asset.directory.create({ sourceId: sourceId, name: folderName });
    return created.id as string;
  } catch (error) {
    if (error instanceof HttpError && error.kind === "conflict") {
      const raced = await findPosterDirectory(sourceId, folderName);
      if (raced) return raced;
    }
    throw error;
  }
}

async function findPosterDirectory(sourceId: string, name: string) {
  const browser = await cmsApi.asset.source.browse({ sourceId: sourceId, page: 1, pageSize: 1 });
  return findRootDirectoryId(browser.allDirectories ?? [], name);
}

async function collectLoosePosters(sourceId: string, providerKey: string) {
  return looseProviderPosters(
    await collectProviderPosters(sourceId, providerKey, false),
    providerKey,
  );
}

async function moveLoosePosters(pending: readonly PosterCandidate[], directoryId: string) {
  let moved = 0;
  let settled = true;
  for (const item of pending) {
    try {
      await cmsApi.asset.extension.update({ extensionId: item.extensionId!,
        expectedRevision: item.revision,
        directoryIds: [directoryId],
      });
      moved += 1;
    } catch {
      settled = false;
      // Keep filing the rest. A single revision conflict does not block the new poster.
    }
  }
  return { moved, settled };
}

async function collapseDuplicatePosters(
  sources: readonly { id: string; providerKey?: string }[],
  sourceId: string,
  providerKey: string,
  directoryId: string,
) {
  const groups = posterDuplicateExtras(
    await collectProviderPosters(sourceId, providerKey, true),
    directoryId,
  );
  let removed = 0;
  let settled = true;
  for (const group of groups) {
    for (const extra of group.extras) {
      if (!extra.extensionId || !extra.revision || !group.keeper.extensionId) {
        settled = false;
        continue;
      }
      try {
        await retargetPoster(sources, extra.extensionId, group.keeper.extensionId);
        await cmsApi.asset.extension.delete({ extensionId: extra.extensionId, idempotencyKey: crypto.randomUUID(),
          expectedRevision: extra.revision,
        });
        removed += 1;
      } catch {
        settled = false;
      }
    }
  }
  return { removed, settled };
}

async function collectProviderPosters(
  sourceId: string,
  providerKey: string,
  includeSubfolders: boolean,
) {
  const pending: PosterCandidate[] = [];
  const seen = new Set<string>();
  for (const keyword of posterLooseKeywords(providerKey)) {
    for (let page = 1; page <= 50; page += 1) {
      const browser = await cmsApi.asset.source.browse({ sourceId: sourceId,
        keyword,
        ...(includeSubfolders ? { includeSubfolders: "true" as const } : {}),
        type: "image",
        page,
        pageSize: 200,
      });
      const items = (browser.items ?? []) as PosterCandidate[];
      for (const item of items) {
        if (!item.extensionId || seen.has(item.extensionId)) continue;
        if (!item.resourceId || !isProviderPosterUrl(providerKey, item.resourceId)) continue;
        if (!cmsBrowserAssetKindRole(item.assetType ?? "", "poster") || item.extensionStatus === "inactive") continue;
        seen.add(item.extensionId);
        pending.push(item);
      }
      if (items.length < 200) break;
    }
  }
  return pending;
}

async function retargetPoster(
  sources: readonly { id: string; providerKey?: string }[],
  fromId: string,
  toId: string,
) {
  for (const source of sources) {
    if (assetProviderHostsRemoteFile(source.providerKey ?? "")) continue;
    for (let page = 1; page <= 50; page += 1) {
      const browser = await cmsApi.asset.source.browse({ sourceId: source.id,
        includeSubfolders: "true",
        page,
        pageSize: 200,
      });
      const items = (browser.items ?? []) as Array<
        PosterCandidate & { posterExtensionId?: string | null }
      >;
      for (const item of items) {
        if (item.posterExtensionId !== fromId || !item.extensionId || !item.revision) continue;
        await cmsApi.asset.extension.update({ extensionId: item.extensionId,
          expectedRevision: item.revision,
          posterExtensionId: toId,
        });
      }
      if (items.length < 200) break;
    }
  }
}

async function reusePoster(
  sourceId: string,
  thumbnailUrl: string,
  directoryId?: string,
) {
  let browser: { items?: PosterCandidate[] };
  try {
    browser = await cmsApi.asset.source.browse({ sourceId: sourceId,
      keyword: posterLookupKeyword(thumbnailUrl),
      includeSubfolders: "true",
      type: "image",
      page: 1,
      pageSize: 200,
    });
  } catch {
    return undefined;
  }
  const existing = chooseExistingPoster(
    browser.items ?? [],
    thumbnailUrl,
    directoryId,
  );
  if (!existing?.extensionId) return undefined;
  if (
    directoryId &&
    existing.revision &&
    !existing.directoryIds?.length
  ) {
    try {
      await cmsApi.asset.extension.update({ extensionId: existing.extensionId,
        expectedRevision: existing.revision,
        directoryIds: [directoryId],
      });
    } catch {
      // The image can still be the poster if filing it lost a revision race.
    }
  }
  return existing.extensionId;
}
