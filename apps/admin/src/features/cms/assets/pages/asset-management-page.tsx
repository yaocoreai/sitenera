import { assetDirectoryDriverBrowsesStorage, assetResourceDriverAddress } from "../../contract/asset-driver.ts";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateResolveCache } from "@admin/common/query/resolve-cached";
import {
  FolderPlus,
  HardDrive,
  House,
  ClipboardPaste,
  Copy,
  LayoutGrid,
  List,
  MoreHorizontal,
  Plus,
  Search,
  Scissors,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { AccessPageGuard, useAccess } from "@admin/common/access";
import { AppDataPagination } from "@admin/common/data";
import { usePathname, useRouter, useSearchParams } from "@admin/common/navigation";
import { PageHeader } from "@admin/common/shell/page-header";
import { cmsSiteQueryKey, useCmsSite } from "@admin/features/cms/site/site-state";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@admin/common/ui/breadcrumb";
import { Button } from "@admin/common/ui/button";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@admin/common/ui/empty";
import { Input } from "@admin/common/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import {
  createStorageFolder,
  FileUploadDialog,
  FolderEditorDialog,
  getParentDirectoryPath,
  pasteStorageEntries,
  updateStorageFolder,
  type FileClipboardEntry,
  type FileClipboardMode,
} from "@admin/features/internal/storage/public";
import { CmsAssetEditorSheet } from "../components/asset-editor-sheet";
import { copyPublishedAddressItem } from "../components/copy-published-address-item";
import {
  AssetBrowserGrid,
  type AssetBrowserDirectory,
} from "../components/asset-browser-grid";
import { useCmsAssetPreview } from "../components/asset-preview";
import { AssetSourceSelect } from "../components/asset-source-select";
import { renderStorageResourcePreviewAction } from "../components/storage-resource-preview-action";
import {
  ProviderResourceImportDialog,
  type ImportedProviderResource,
} from "../components/provider-resource-import-dialog";
import { providerAttachesMissingPosters, providerPosterSourceUrl } from "../lib/poster-card";
import { cmsAssetAcceptsOEmbedDimensions } from "../lib/asset-kind";
import { cmsAssetOEmbedDimensions } from "../lib/oembed";
import { posterDirectoryName } from "../lib/poster-directory";
import {
  attachMissingProviderPosters,
  ensureProviderPosterFolder,
  resolveOEmbedPosterExtensionId,
} from "../lib/poster-from-oembed";
import { createCmsAssetDirectoryPathMap } from "../lib/directories";
import { useAssetBrowserQuery } from "../hooks/use-asset-browser-query";
import { cmsAssetPublishedAddress } from "../lib/published-address";
import { cmsAssetStorageDeliveryPathPrefix } from "../lib/storage-upload";
import { deleteStorageFolderIfPresent } from "../lib/storage-folder";
import { createCopiedAssetExtension } from "../lib/asset-copy";
import { pastedStorageAssetSelection, planVirtualAssetPaste } from "../lib/asset-paste";
import { cmsApi } from "@admin/api/modules/cms";
import type { CmsAssetDirectory, CmsAssetProvider, CmsAssetResource, CmsAssetSource } from "../lib/asset";
import { t, msg } from "@admin/common/i18n";

const pageSizeOptions = [50, 100, 150, 200];
const emptyCmsAssetDirectories: CmsAssetDirectory[] = [];
const errorMessage = (error: unknown) =>
  error instanceof Error ? t(error.message) : t("Request failed");
type ResourceEditorState = {
  key: string;
  resource: CmsAssetResource;
};
type DirectoryEditorState = { directory?: AssetBrowserDirectory };
type AssetClipboardItem =
  | { kind: "directory"; id: string; directory: AssetBrowserDirectory }
  | { kind: "resource"; id: string; resource: CmsAssetResource };
type AssetClipboard = {
  sourceId: string;
  sourceDirectoryId?: string;
  sourceDirectory?: string;
  searching: boolean;
  mode: FileClipboardMode;
  items: AssetClipboardItem[];
};

export default function AssetManagementPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { canAccessAction } = useAccess();
  const {
    activeSiteId: siteId,
    isLoading: siteContextLoading,
    error: siteContextError,
  } = useCmsSite();
  const canCreate = canAccessAction("site.assets.create").allowed;
  const canUpdate = canAccessAction("site.assets.update").allowed;
  const canDelete = canAccessAction("site.assets.delete").allowed;
  const updateQuery = useCallback(
    (updates: Record<string, string | number | null>) => {
      const params = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(updates)) {
        if (
          value === null ||
          value === "" ||
          (key === "page" && value === 1) ||
          (key === "pageSize" && value === pageSizeOptions[0])
        )
          params.delete(key);
        else params.set(key, String(value));
      }
      router.push(params.size ? `${pathname}?${params.toString()}` : pathname);
    },
    [pathname, router, searchParams],
  );

  const sourceIdParam = searchParams.get("sourceId") ?? "";
  const directoryId = searchParams.get("directoryId") ?? undefined;
  const directory = searchParams.get("directory") ?? undefined;
  const keyword = searchParams.get("keyword") ?? "";
  const type = searchParams.get("type") ?? "all";
  const status = searchParams.get("status") ?? "all";
  const viewMode = searchParams.get("viewMode") === "table" ? "table" : "grid";
  const page = Math.max(1, Number(searchParams.get("page")) || 1);
  const pageSize = pageSizeOptions.includes(
    Number(searchParams.get("pageSize")),
  )
    ? Number(searchParams.get("pageSize"))
    : pageSizeOptions[0];
  const [resourceEditor, setResourceEditor] = useState<ResourceEditorState>();
  const [directoryEditor, setDirectoryEditor] =
    useState<DirectoryEditorState>();
  const [directoryName, setDirectoryName] = useState("");
  const [directoryParentId, setDirectoryParentId] = useState("root");
  const [storageUploadOpen, setStorageUploadOpen] = useState(false);
  const [providerImportOpen, setProviderImportOpen] = useState(false);
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(
    new Set(),
  );
  const [clipboard, setClipboard] = useState<AssetClipboard>();

  const sourcesQuery = useQuery({
    queryKey: ["cms-asset-sources", siteId],
    queryFn: () => cmsApi.asset.source.list({ siteId: siteId }),
    enabled: Boolean(siteId),
  });
  const sources = (sourcesQuery.data ?? []) as readonly CmsAssetSource[];
  const source =
    sources.find((item) => item.id === sourceIdParam) ?? sources[0];
  const catalogQuery = useQuery({
    queryKey: ["cms-asset-provider-catalog"],
    queryFn: () => cmsApi.asset.provider.list(),
  });
  const providers = (catalogQuery.data?.providers ??
    []) as readonly CmsAssetProvider[];
  const provider = source
    ? providers.find((item) => item.key === source.providerKey)
    : undefined;
  const browserQuery = useAssetBrowserQuery({
    source,
    directoryId,
    directory,
    keyword,
    type,
    status,
    page,
    pageSize,
  });
  const browser = browserQuery.data;
  const resources = browser?.items ?? [];
  const directories = browser?.directories ?? [];
  const { openPreview, previewUi, isPreviewable } = useCmsAssetPreview(resources);
  const allDirectories = (browser?.allDirectories ?? emptyCmsAssetDirectories) as CmsAssetDirectory[];
  const selectedItems = useMemo<AssetClipboardItem[]>(() => {
    const selected: AssetClipboardItem[] = [];
    for (const item of directories) {
      const id = "id" in item ? item.id : item.path;
      if (selectedItemIds.has(id))
        selected.push({ kind: "directory", id, directory: item });
    }
    for (const item of resources) {
      const id = item.extensionId ?? `${item.sourceId}:${item.resourceId}`;
      if (selectedItemIds.has(id))
        selected.push({ kind: "resource", id, resource: item });
    }
    return selected;
  }, [directories, resources, selectedItemIds]);

  const refreshAssetBrowser = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["cms-asset-browser"] }),
    [queryClient],
  );
  const invalidateAssets = useCallback(
    async () => {
      await refreshAssetBrowser();
      await invalidateResolveCache(queryClient, ["cms-asset"]);
    },
    [queryClient, refreshAssetBrowser],
  );
  const viewedItems = browser?.items;
  useEffect(() => {
    const providerKey = source?.providerKey;
    if (!siteId || !providerKey || !posterDirectoryName(providerKey)) return;
    void (async () => {
      const moved = await ensureProviderPosterFolder(siteId, providerKey);
      const attached =
        providerAttachesMissingPosters(providerKey) && viewedItems?.length
          ? await attachMissingProviderPosters(siteId, providerKey, viewedItems)
          : 0;
      if (moved > 0 || attached > 0) void invalidateAssets();
    })();
  }, [invalidateAssets, siteId, source?.providerKey, viewedItems]);
  const saveDirectory = useMutation({
    mutationFn: async (submittedName?: string) => {
      const name = (submittedName ?? "").trim();
      if (!name) throw new Error(msg("Enter a folder name"));
      return assetDirectoryDriverBrowsesStorage(source?.directoryDriverKey ?? "")
        ? directoryEditor?.directory && "path" in directoryEditor.directory
          ? updateStorageFolder({
              mountKey,
              folderId: directoryEditor.directory.path,
              name,
            })
          : createStorageFolder({
              mountKey,
              name,
              parentId: directory ?? null,
              visibility: "public",
            })
        : directoryEditor?.directory && "id" in directoryEditor.directory
          ? cmsApi.asset.directory.update({ directoryId: directoryEditor.directory.id,
              name,
              parentId: directoryParentId === "root" ? null : directoryParentId,
              expectedRevision: directoryEditor.directory.revision,
            })
          : cmsApi.asset.directory.create({ sourceId: source!.id,
              name,
              ...(directoryParentId === "root"
                ? {}
                : { parentId: directoryParentId }),
            });
    },
    onSuccess: async () => {
      const updating = Boolean(directoryEditor?.directory);
      toast.success(
        assetDirectoryDriverBrowsesStorage(source?.directoryDriverKey ?? "")
          ? updating
            ? t("Storage directory updated")
            : t("Storage directory created")
          : updating
            ? t("Virtual directory updated")
            : t("Virtual directory saved"),
      );
      setDirectoryEditor(undefined);
      await refreshAssetBrowser();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const importResources = useMutation({
    mutationFn: async (items: ImportedProviderResource[]) => {
      const item = items[0];
      if (!item) throw new Error(msg("No provider resource selected"));
      const thumbnailUrl = providerPosterSourceUrl(
        source?.providerKey ?? "",
        item.resourceId,
        item.oembed?.thumbnailUrl,
      );
      const posterExtensionId = thumbnailUrl
        ? await resolveOEmbedPosterExtensionId(
            siteId,
            thumbnailUrl,
            source?.providerKey ?? "",
          )
        : undefined;
      return cmsApi.asset.extension.create({ sourceId: source!.id,
        resourceId: item.resourceId,
        type: item.type,
        ...(item.titleOverride ? { titleOverride: item.titleOverride } : {}),
        ...(item.remark ? { remark: item.remark } : {}),
        directoryIds: directoryId ? [directoryId] : [],
        status: "active",
        ...(cmsAssetAcceptsOEmbedDimensions(String(item.type))
          ? cmsAssetOEmbedDimensions(item.oembed)
          : {}),
        ...(posterExtensionId ? { posterExtensionId } : {}),
      });
    },
    onSuccess: async () => {
      toast.success(t("Provider resource added"));
      setProviderImportOpen(false);
      await refreshAssetBrowser();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const selectSource = (next: CmsAssetSource) => {
    setSelectedItemIds(new Set());
    updateQuery({
      sourceId: next.id,
      directoryId: null,
      directory: null,
      keyword: null,
      page: 1,
    });
    void refreshAssetBrowser();
  };
  const openDirectory = (item: (typeof directories)[number]) => {
    setSelectedItemIds(new Set());
    if ("id" in item) {
      updateQuery({ directoryId: item.id, directory: null, page: 1 });
      return;
    }
    updateQuery({
      directory: item.path === "/" ? null : item.path,
      directoryId: null,
      page: 1,
    });
  };
  const copyOrCutItems = (
    mode: FileClipboardMode,
    items: AssetClipboardItem[],
  ) => {
    if (!source || !items.length) return;
    setClipboard({
      sourceId: source.id,
      sourceDirectoryId: directoryId,
      sourceDirectory: directory,
      searching: Boolean(keyword.trim()),
      mode,
      items,
    });
    toast.success(
      t(
        items.length === 1
          ? mode === "copy" ? msg("Copied {count} item") : msg("Cut {count} item")
          : mode === "copy" ? msg("Copied {count} items") : msg("Cut {count} items"),
        { count: items.length },
      ),
    );
  };
  const copyOrCutSelection = (mode: FileClipboardMode) => {
    if (!selectedItems.length) return;
    copyOrCutItems(mode, selectedItems);
    setSelectedItemIds(new Set());
  };

  const pasteClipboard = async () => {
    if (!source || !clipboard) return;
    if (clipboard.sourceId !== source.id) {
      toast.error(t("Assets can only be pasted within the same source"));
      return;
    }
    if (
      !(await confirm({
        title: msg("Confirm paste?"),
        description: clipboard.items.length === 1 ? t("{action} 1 selected item to the current directory.", { action: t(clipboard.mode === "copy" ? "Copy" : msg("Move")) }) : t("{action} {length} selected items to the current directory.", { action: t(clipboard.mode === "copy" ? "Copy" : msg("Move")), length: clipboard.items.length }),
      }))
    )
      return;
    try {
      const pasted =
        assetDirectoryDriverBrowsesStorage(source.directoryDriverKey)
          ? await pastedStorageAssetSelection({
              mode: clipboard.mode,
              targetFolderId: directory ?? null,
              entries: clipboard.items.map((item) =>
                item.kind === "directory"
                  ? {
                      kind: "folder" as const,
                      id:
                        "path" in item.directory
                          ? item.directory.path
                          : item.directory.id,
                      name: item.directory.name,
                    }
                  : {
                      kind: "file" as const,
                      id: item.resource.resourceId,
                      name: item.resource.title,
                      folderPath: item.resource.logicalPath
                        ? getParentDirectoryPath(item.resource.logicalPath)
                        : null,
                    },
              ),
              result: await pasteStorageEntries({
                mountKey,
                mode: clipboard.mode,
                targetFolderId: directory ?? null,
                entries: clipboard.items.map(
                  (item): Pick<FileClipboardEntry, "kind" | "id"> =>
                    item.kind === "directory"
                      ? {
                          kind: "folder",
                          id:
                            "path" in item.directory
                              ? item.directory.path
                              : item.directory.id,
                        }
                      : { kind: "file", id: item.resource.resourceId },
                ),
              }),
              ensure: async (fileId, sourceFileId) =>
                cmsApi.asset.storage.ensure({
                  siteId,
                  sourceId: source.id,
                  storageEntryId: fileId,
                  ...(sourceFileId
                    ? { sourceStorageEntryId: sourceFileId }
                    : {}),
                }),
            })
          : await pasteVirtualAssets(clipboard, directoryId);
      toast.success(
        t(
          clipboard.items.length === 1
            ? clipboard.mode === "copy" ? "{count} item copied" : "{count} item moved"
            : clipboard.mode === "copy" ? "{count} items copied" : "{count} items moved",
          { count: clipboard.items.length },
        ),
      );
      setClipboard(undefined);
      setSelectedItemIds(
        new Set([...pasted.directoryIds, ...pasted.resourceIds]),
      );
      await refreshAssetBrowser();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const deleteSelection = async () => {
    if (!source || !selectedItems.length) return;
    if (
      !(await confirm({
        title: msg("Delete selected assets?"),
        description: selectedItems.length === 1 ? t("Delete 1 selected item? Storage-backed Assets delete both the Asset and its managed file.") : t("Delete {length} selected items? Storage-backed Assets delete both the Asset and its managed file.", { length: selectedItems.length }),
        variant: "destructive",
      }))
    )
      return;
    try {
      const directoryIds = new Set(
        selectedItems
          .filter(
            (
              item,
            ): item is Extract<AssetClipboardItem, { kind: "directory" }> =>
              item.kind === "directory",
          )
          .map((item) => item.id),
      );
      const resources = selectedItems.filter((item) => item.kind === "resource");
      const storageDirectories = selectedItems.filter(
        (item): item is Extract<AssetClipboardItem, { kind: "directory" }> =>
          item.kind === "directory" &&
          "path" in item.directory &&
          !hasSelectedDirectoryAncestor(item.directory, directoryIds, allDirectories),
      );
      const virtualDirectories = selectedItems
        .filter(
          (item): item is Extract<AssetClipboardItem, { kind: "directory" }> =>
            item.kind === "directory" && "id" in item.directory,
        )
        .sort(
          (left, right) =>
            directoryDepth(right.directory as CmsAssetDirectory, allDirectories) -
            directoryDepth(left.directory as CmsAssetDirectory, allDirectories),
        );
      for (const item of resources) {
        const asset = item.resource;
        if (!asset.extensionId || !asset.revision) continue;
        if (
          asset.capabilities?.deleteSourceResource &&
          asset.storageUpdatedAt
        ) {
          await cmsApi.asset.storage.delete({
            assetId: asset.extensionId,
            expectedRevision: asset.revision,
            expectedStorageUpdatedAt: asset.storageUpdatedAt,
            idempotencyKey: crypto.randomUUID(),
          });
        } else {
          await cmsApi.asset.extension.delete({ extensionId: asset.extensionId, idempotencyKey: crypto.randomUUID(),
            expectedRevision: asset.revision,
          });
        }
      }
      for (const item of virtualDirectories) {
        if (!("id" in item.directory)) continue;
        await cmsApi.asset.directory.delete({ directoryId: item.directory.id,
          expectedRevision: item.directory.revision,
        });
      }
      for (const item of storageDirectories) {
        if (!("path" in item.directory)) continue;
        await deleteStorageTree(item.directory.path);
      }
      toast.success(t("Selected assets deleted"));
      setSelectedItemIds(new Set());
      await invalidateAssets();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const deleteStorageTree = async (path: string) => {
    if (!source) return;
    const managedAssets: CmsAssetResource[] = [];
    let browsePage = 1;
    while (true) {
      const response = await cmsApi.asset.source.browse({ sourceId: source.id,
        directory: path,
        includeSubfolders: true,
        page: browsePage,
        pageSize: 200,
      });
      managedAssets.push(
        ...(response.items as readonly CmsAssetResource[]).filter(
          (item) => item.extensionId && item.revision && item.storageUpdatedAt,
        ),
      );
      if (browsePage * 200 >= response.total) break;
      browsePage += 1;
    }
    for (const asset of managedAssets) {
      await cmsApi.asset.storage.delete({
        assetId: asset.extensionId!,
        expectedRevision: asset.revision!,
        expectedStorageUpdatedAt: asset.storageUpdatedAt!,
        idempotencyKey: crypto.randomUUID(),
      });
    }
    await deleteStorageFolderIfPresent(path, mountKey);
  };

  const pasteVirtualAssets = async (
    current: AssetClipboard,
    targetDirectoryId?: string,
  ) => {
    const directoryIds: string[] = [];
    const resourceIds: string[] = [];
    const selectedDirectories = current.items.filter(
      (item): item is Extract<AssetClipboardItem, { kind: "directory" }> =>
        item.kind === "directory" && "id" in item.directory,
    );
    const selectedDirectoryIds = new Set(
      selectedDirectories.map(
        (item) => (item.directory as CmsAssetDirectory).id,
      ),
    );
    const roots = selectedDirectories.filter((item) => {
      let parentId: string | null | undefined = (item.directory as CmsAssetDirectory).parentId;
      while (parentId) {
        if (selectedDirectoryIds.has(parentId)) return false;
        parentId = allDirectories.find(
          (entry) => entry.id === parentId,
        )?.parentId;
      }
      return true;
    });
    if (current.mode === "move") {
      for (const item of roots) {
        const folder = item.directory as CmsAssetDirectory;
        await cmsApi.asset.directory.update({ directoryId: folder.id,
          name: folder.name,
          parentId: targetDirectoryId ?? null,
          expectedRevision: folder.revision,
        });
        directoryIds.push(folder.id);
      }
    } else {
      const copiedDirectoryIds = new Map<string, string>();
      for (const root of roots) {
        const rootDirectory = root.directory as CmsAssetDirectory;
        const tree = allDirectories
          .filter((candidate) =>
            isDirectoryDescendant(candidate, rootDirectory.id, allDirectories),
          )
          .sort(
            (left, right) =>
              directoryDepth(left, allDirectories) -
              directoryDepth(right, allDirectories),
          );
        for (const folder of tree) {
          const created = await cmsApi.asset.directory.create({ sourceId: source!.id,
            name: folder.name,
            parentId:
              folder.id === rootDirectory.id
                ? targetDirectoryId
                : copiedDirectoryIds.get(folder.parentId!),
            ...(folder.id === rootDirectory.id ? { copyName: true } : {}),
          });
          copiedDirectoryIds.set(folder.id, created.id);
          if (folder.id === rootDirectory.id) directoryIds.push(created.id);
          let browsePage = 1;
          while (true) {
            const response = await cmsApi.asset.source.browse({ sourceId: source!.id,
              directoryId: folder.id,
              page: browsePage,
              pageSize: 200,
            });
            for (const asset of response.items) {
              await createCopiedAssetExtension(
                source!.id,
                asset,
                copiedDirectoryIds.get(folder.id)!,
              );
            }
            if (browsePage * 200 >= response.total) break;
            browsePage += 1;
          }
        }
      }
    }
    const selectedRoots = roots.map(
      (item) => item.directory as CmsAssetDirectory,
    );
    for (const item of current.items) {
      if (item.kind !== "resource") continue;
      const asset = item.resource;
      if (!asset.extensionId || !asset.revision) continue;
      const plan = planVirtualAssetPaste({
        mode: current.mode,
        directoryIds: asset.directoryIds ?? [],
        selectedRoots,
        directories: allDirectories,
        searching: current.searching,
        sourceDirectoryId: current.sourceDirectoryId,
        targetDirectoryId,
      });
      if (plan.skip) continue;
      if (current.mode === "copy") {
        const created = await createCopiedAssetExtension(source!.id, asset, targetDirectoryId);
        if (created?.extensionId) resourceIds.push(created.extensionId);
        continue;
      }
      resourceIds.push(asset.extensionId);
      await cmsApi.asset.extension.update({ extensionId: asset.extensionId,
        expectedRevision: asset.revision,
        directoryIds: plan.directoryIds ?? [],
      });
    }
    return { directoryIds, resourceIds };
  };
  const editResource = (resource: CmsAssetResource) =>
    setResourceEditor({
      key:
        resource.extensionId ?? `${resource.sourceId}:${resource.resourceId}`,
      resource,
    });
  const registerResource = async (resource: CmsAssetResource) => {
    try {
      await cmsApi.asset.extension.create({ sourceId: source!.id,
        resourceId: resource.resourceId,
        type: resource.assetType,
        directoryIds: directoryId ? [directoryId] : [],
        status: "active",
      });
      toast.success(t("Provider resource added"));
      await refreshAssetBrowser();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const removeResource = async (resource: CmsAssetResource) => {
    if (
      !resource.extensionId ||
      !resource.revision ||
      !(await confirm({
        title: msg("Delete CMS Asset?"),
        description:
          resource.resolution === "missing"
            ? t("Storage file for “{title}” is missing. Delete the CMS Asset record? Referenced Assets cannot be deleted.", { title: resource.title })
            : t("Delete “{title}” from the CMS Asset library? The Storage file or third-party resource is retained. Referenced Assets cannot be deleted.", { title: resource.title }),
        variant: "destructive",
      }))
    )
      return;
    try {
      await cmsApi.asset.extension.delete({ extensionId: resource.extensionId, idempotencyKey: crypto.randomUUID(),
        expectedRevision: resource.revision,
      });
      toast.success(t("CMS Asset deleted; source resource retained"));
      await invalidateAssets();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const removeStorageFile = async (resource: CmsAssetResource) => {
    if (
      !resource.extensionId ||
      !resource.revision ||
      !resource.storageUpdatedAt ||
      !(await confirm({
        title: msg("Delete Storage file and CMS Asset?"),
        description: t("Permanently delete “{title}” from this Site Storage mount and remove its CMS Asset record? Referenced Assets cannot be deleted.", { title: resource.title }),
        variant: "destructive",
      }))
    )
      return;
    try {
      await cmsApi.asset.storage.delete({
        assetId: resource.extensionId,
        expectedRevision: resource.revision,
        expectedStorageUpdatedAt: resource.storageUpdatedAt,
        idempotencyKey: crypto.randomUUID(),
      });
      toast.success(t("Storage file and CMS Asset deleted"));
      await invalidateAssets();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const removeDirectory = async (item: AssetBrowserDirectory) => {
    if ("path" in item) {
      if (
        !(await confirm({
          title: msg("Delete Storage directory?"),
          description: t("Recursively delete “{path}” and all descendants? This cannot be undone.", { path: item.path }),
          variant: "destructive",
        }))
      )
        return;
      try {
        await deleteStorageTree(item.path);
        toast.success(t("Storage directory deleted"));
        await invalidateAssets();
      } catch (error) {
        toast.error(errorMessage(error));
      }
      return;
    }
    if (
      !(await confirm({
        title: msg("Delete virtual directory?"),
        description: t("Delete empty directory “{name}”?", { name: item.name }),
        variant: "destructive",
      }))
    )
      return;
    try {
      await cmsApi.asset.directory.delete({ directoryId: item.id, expectedRevision: item.revision });
      toast.success(t("Virtual directory deleted"));
      await refreshAssetBrowser();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const openStorageUpload = async () => {
    setStorageUploadOpen(true);
  };
  const issueUploadTicket = async (file: File) => {
    if (!source) throw new Error(msg("Select an Asset source"));
    const extension = file.name.includes(".")
      ? file.name.split(".").at(-1)
      : undefined;
    return (
      await cmsApi.asset["upload-ticket"].issue({ sourceId: source.id,
        pathPrefix: directory ?? "",
        deliveryPathPrefix: cmsAssetStorageDeliveryPathPrefix(file),
        maxFileSize: file.size,
        allowedMimeTypes: file.type ? [file.type] : [],
        allowedExtensions: extension ? [extension] : [],
        visibility: "public",
      })
    ).token;
  };
  const selectStorageFile = async (file: { id: string }) => {
    if (!source) return;
    try {
      const result = await cmsApi.asset.storage.ensure({ siteId: siteId, sourceId: source.id, storageEntryId: file.id });
      toast.success(
        result.created
          ? t("Storage file registered as a CMS Asset")
          : t("Storage Asset already registered"),
      );
      await refreshAssetBrowser();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const registerUploadedStorageFile = async (file: { id: string }) => {
    if (!source) throw new Error(msg("Select an Asset source"));
    await cmsApi.asset.storage.ensure({ siteId: siteId, sourceId: source.id, storageEntryId: file.id });
    await refreshAssetBrowser();
  };

  const total = browser?.total ?? 0;
  const failed =
    (Boolean(siteContextError) && !siteId) ||
    (sourcesQuery.isError && sourcesQuery.data === undefined) ||
    (catalogQuery.isError && catalogQuery.data === undefined) ||
    (browserQuery.isError && browserQuery.data === undefined);
  const browserLoading = browserQuery.isLoading;
  const browserFailed = browserQuery.isError && browserQuery.data === undefined;
  const mountKey =
    source && typeof source.config.mountKey === "string"
      ? source.config.mountKey
      : undefined;
  const directoryPaths = useMemo(
    () => createCmsAssetDirectoryPathMap(allDirectories),
    [allDirectories],
  );
  const batchSelection = source
    ? {
        count: selectedItems.length,
        onClear: () => setSelectedItemIds(new Set()),
        actions: [
          {
            key: "copy",
            label: "Copy",
            icon: <Copy className="size-4" />,
            onClick: () => copyOrCutSelection("copy"),
          },
          {
            key: "cut",
            label: "Cut",
            icon: <Scissors className="size-4" />,
            onClick: () => copyOrCutSelection("move"),
          },
          {
            key: "paste",
            label: "Paste",
            icon: <ClipboardPaste className="size-4" />,
            requiresSelection: false,
            disabled: clipboard?.sourceId !== source.id,
            onClick: () => void pasteClipboard(),
          },
          ...(canDelete
            ? [
                {
                  key: "delete",
                  label: "Delete",
                  icon: <Trash2 className="size-4" />,
                  variant: "destructive" as const,
                  onClick: () => void deleteSelection(),
                },
              ]
            : []),
        ],
      }
    : undefined;

  return (
    <AccessPageGuard nodeKey="asset-management">
      <div className="flex flex-col gap-5">
        <PageHeader
          title={t("Asset management")}
          description={t("Manage assets and folders in the “{source}” source.", { source: source?.label ?? "Asset" })}
        />
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-3">
            {!source &&
            (siteContextLoading ||
              (sourcesQuery.data === undefined &&
                (sourcesQuery.isLoading || sourcesQuery.isFetching)) ||
              (catalogQuery.data === undefined &&
                (catalogQuery.isLoading || catalogQuery.isFetching))) ? (
              <div className="rounded-md border p-6 text-sm text-muted-foreground">
                {t("Loading CMS Asset data…")}</div>
            ) : !source && failed ? (
              <div className="flex flex-col items-start gap-3 rounded-md border border-destructive/40 p-6 text-sm text-destructive">
                <p>{siteContextError && !siteId ? t("Failed to load site.") : t("CMS Asset data could not be loaded.")}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (siteContextError && !siteId) {
                      void queryClient.invalidateQueries({ queryKey: cmsSiteQueryKey });
                      return;
                    }
                    void sourcesQuery.refetch();
                    void catalogQuery.refetch();
                    void browserQuery.refetch();
                  }}
                >
                  {t("Try again")}</Button>
              </div>
            ) : source ? (
              <>
                <div className="flex items-center gap-2 rounded-md border px-3 py-1">
                  <Breadcrumb className="min-w-0 flex-1">
                    <BreadcrumbList>
                      <BreadcrumbItem>
                        <AssetSourceSelect
                          sourceId={source.id}
                          sources={sources}
                          onValueChange={(value) => {
                            const next = sources.find(
                              (item) => item.id === value,
                            );
                            if (next) selectSource(next);
                          }}
                        />
                      </BreadcrumbItem>
                      <BreadcrumbSeparator />
                      <BreadcrumbItem>
                        <BreadcrumbLink
                          className="cursor-pointer"
                          aria-label={t("Asset source root")}
                          title={t("Asset source root")}
                          onClick={() => selectSource(source)}
                        >
                          <House className="size-4" />
                        </BreadcrumbLink>
                      </BreadcrumbItem>
                      {((browser?.breadcrumbs ?? []) as any[])
                        .filter((item) => item.name !== "/")
                        .map((item, index, values) => (
                          <React.Fragment
                            key={
                              item.id ?? item.path ?? `${item.name}-${index}`
                            }
                          >
                            <BreadcrumbSeparator />
                            <BreadcrumbItem>
                              {index === values.length - 1 ? (
                                <BreadcrumbPage>{item.name}</BreadcrumbPage>
                              ) : (
                                <BreadcrumbLink
                                  className="cursor-pointer"
                                  onClick={() =>
                                    updateQuery({
                                      directoryId: item.id ?? null,
                                      directory:
                                        item.path && item.path !== "/"
                                          ? item.path
                                          : null,
                                      page: 1,
                                    })
                                  }
                                >
                                  {item.name}
                                </BreadcrumbLink>
                              )}
                            </BreadcrumbItem>
                          </React.Fragment>
                        ))}
                    </BreadcrumbList>
                  </Breadcrumb>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant={viewMode === "grid" ? "secondary" : "ghost"}
                      size="sm"
                      className="size-7 px-0"
                      aria-label={t("Grid view")}
                      onClick={() => updateQuery({ viewMode: "grid" })}
                    >
                      <LayoutGrid className="size-4" />
                    </Button>
                    <Button
                      type="button"
                      variant={viewMode === "table" ? "secondary" : "ghost"}
                      size="sm"
                      className="size-7 px-0"
                      aria-label={t("Table view")}
                      onClick={() => updateQuery({ viewMode: "table" })}
                    >
                      <List className="size-4" />
                    </Button>
                  </div>
                </div>

                <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                  <div className="flex flex-wrap items-center justify-center gap-2 md:justify-start">
                    {canCreate &&
                    source.capabilities.registerResource &&
                    source.status === "active" ? (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() =>
                          assetResourceDriverAddress(source.resourceDriverKey) === "storage"
                            ? void openStorageUpload()
                            : setProviderImportOpen(true)
                        }
                      >
                        {assetResourceDriverAddress(source.resourceDriverKey) === "storage" ? (
                          <Upload className="size-4" />
                        ) : (
                          <Plus className="size-4" />
                        )}
                        {assetResourceDriverAddress(source.resourceDriverKey) === "storage"
                          ? t("Upload files")
                          : t("Add resources")}
                      </Button>
                    ) : null}
                    {canCreate && source.capabilities.createDirectory ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setDirectoryName("");
                          setDirectoryParentId(directoryId ?? "root");
                          setDirectoryEditor({});
                        }}
                      >
                        <FolderPlus className="size-4" />
                        {t("Create folder")}</Button>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2 md:shrink-0 md:justify-end">
                    <form
                      className="flex w-full min-w-0 max-w-[320px] items-center gap-2 md:w-auto"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const value = new FormData(event.currentTarget).get(
                          "keyword",
                        );
                        const nextKeyword =
                          typeof value === "string" ? value.trim() : "";
                        if (nextKeyword !== keyword || page !== 1)
                          setSelectedItemIds(new Set());
                        updateQuery({
                          keyword: nextKeyword || null,
                          page: 1,
                        });
                      }}
                    >
                      <Input
                        key={keyword}
                        className="h-8 w-full min-w-0 max-w-[280px] md:w-[280px]"
                        name="keyword"
                        defaultValue={keyword}
                        placeholder={t("Search current folder and subfolders")}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        className="size-8 shrink-0 px-0"
                        aria-label={t("Search")}
                      >
                        <Search className="size-4" />
                      </Button>
                    </form>
                  </div>
                </div>

                <div>
                  <div className="py-3">
                  <AssetBrowserGrid
                    viewMode={viewMode}
                    directories={directories}
                    resources={resources}
                    selectedItemIds={selectedItemIds}
                    cutItemIds={
                      clipboard?.mode === "move" && clipboard.sourceId === source.id
                        ? new Set(clipboard.items.map((item) => item.id))
                        : undefined
                    }
                    directorySelection="corner"
                    onSelectedItemIdsChange={setSelectedItemIds}
                    onToggleItem={(id) =>
                      setSelectedItemIds((current) => {
                        const visible = new Set<string>();
                        for (const item of directories) {
                          visible.add("id" in item ? item.id : item.path);
                        }
                        for (const item of resources) {
                          visible.add(
                            item.extensionId ??
                              `${item.sourceId}:${item.resourceId}`,
                          );
                        }
                        const next = new Set<string>();
                        for (const selectedId of current) {
                          if (visible.has(selectedId)) next.add(selectedId);
                        }
                        if (next.has(id)) next.delete(id);
                        else next.add(id);
                        return next;
                      })
                    }
                    loading={browserLoading}
                    error={browserFailed}
                    errorMessage={
                      browserQuery.error
                        ? errorMessage(browserQuery.error)
                        : siteContextError
                          ? errorMessage(siteContextError)
                          : msg("Asset source could not be loaded")
                    }
                    onRetry={() => {
                      void sourcesQuery.refetch();
                      void catalogQuery.refetch();
                      void browserQuery.refetch();
                    }}
                    emptyMessage={
                      keyword
                        ? t("No assets match the current filters")
                        : t("This folder is empty")
                    }
                    emptyAction={
                      clipboard?.sourceId === source.id ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void pasteClipboard()}
                        >
                          {t("Paste")}</Button>
                      ) : undefined
                    }
                    onOpenDirectory={openDirectory}
                    renderResourcePreviewAction={(resource) =>
                      renderStorageResourcePreviewAction({
                        resource,
                        resourceDriverKey: source.resourceDriverKey,
                        canCreate,
                        canDelete,
                        onAdd: (item) =>
                          void selectStorageFile({ id: item.resourceId }),
                        onDeleteMissing: (item) => void removeResource(item),
                      })
                    }
                    renderDirectoryActions={(item) => (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="secondary"
                            size="icon"
                            className="size-8"
                            aria-label={t("Actions for {name}", { name: item.name })}
                          >
                            <MoreHorizontal className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
                          <DropdownMenuItem onClick={() => openDirectory(item)}>
                            {t("Open")}</DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() =>
                              copyOrCutItems("copy", [
                                {
                                  kind: "directory",
                                  id: "id" in item ? item.id : item.path,
                                  directory: item,
                                },
                              ])
                            }
                          >
                            {t("Copy")}</DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() =>
                              copyOrCutItems("move", [
                                {
                                  kind: "directory",
                                  id: "id" in item ? item.id : item.path,
                                  directory: item,
                                },
                              ])
                            }
                          >
                            {t("Cut")}</DropdownMenuItem>
                          {clipboard?.sourceId === source.id ? (
                            <DropdownMenuItem
                              onClick={() => void pasteClipboard()}
                            >
                              {t("Paste")}</DropdownMenuItem>
                          ) : null}
                          {canUpdate ? (
                            <DropdownMenuItem
                              onClick={() => {
                                setDirectoryName(item.name);
                                setDirectoryParentId(
                                  "id" in item
                                    ? (item.parentId ?? "root")
                                    : "root",
                                );
                                setDirectoryEditor({ directory: item });
                              }}
                            >
                              {t("Edit")}</DropdownMenuItem>
                          ) : null}
                          {canDelete ? (
                            <DropdownMenuItem
                              variant="destructive"
                              onClick={() => void removeDirectory(item)}
                            >
                              {t("Delete")}</DropdownMenuItem>
                          ) : null}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                    renderResourceActions={(resource) => {
                      const publishedAddress = cmsAssetPublishedAddress({
                        resourceDriverKey: source.resourceDriverKey,
                        resolution: resource.resolution,
                        deliveryUrl: resource.delivery?.url,
                        publishedUrl: resource.publishedUrl,
                        resourceId: resource.resourceId,
                      });
                      return resource.extensionId ||
                      isPreviewable(resource) ||
                      publishedAddress ||
                      (canCreate && !resource.extensionId) ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="secondary"
                              size="icon"
                              className="size-8"
                              aria-label={t("Actions for {title}", { title: resource.title })}
                            >
                              <MoreHorizontal className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuLabel>{t("Actions")}</DropdownMenuLabel>
                            {isPreviewable(resource) ? (
                              <DropdownMenuItem
                                onClick={() => openPreview(resource)}
                              >
                                {t("Preview")}</DropdownMenuItem>
                            ) : null}
                            {publishedAddress ? copyPublishedAddressItem(publishedAddress) : null}
                            <DropdownMenuItem
                              onClick={() =>
                                copyOrCutItems("copy", [
                                  {
                                    kind: "resource",
                                    id:
                                      resource.extensionId ??
                                      `${resource.sourceId}:${resource.resourceId}`,
                                    resource,
                                  },
                                ])
                              }
                            >
                              {t("Copy")}</DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() =>
                                copyOrCutItems("move", [
                                  {
                                    kind: "resource",
                                    id:
                                      resource.extensionId ??
                                      `${resource.sourceId}:${resource.resourceId}`,
                                    resource,
                                  },
                                ])
                              }
                            >
                              {t("Cut")}</DropdownMenuItem>
                            {clipboard?.sourceId === source.id ? (
                              <DropdownMenuItem
                                onClick={() => void pasteClipboard()}
                              >
                                {t("Paste")}</DropdownMenuItem>
                            ) : null}
                            {!resource.extensionId &&
                            canCreate &&
                            (assetResourceDriverAddress(source.resourceDriverKey) === "storage" ||
                              resource.capabilities?.select) ? (
                              <DropdownMenuItem
                                onClick={() =>
                                  assetResourceDriverAddress(source.resourceDriverKey) === "storage"
                                    ? void selectStorageFile({
                                        id: resource.resourceId,
                                      })
                                    : void registerResource(resource)
                                }
                              >
                                {t("Add to assets")}</DropdownMenuItem>
                            ) : null}
                            {resource.extensionId &&
                            canUpdate &&
                            resource.capabilities?.editCmsMetadata ? (
                              <DropdownMenuItem
                                onClick={() => editResource(resource)}
                              >
                                {t("Edit")}</DropdownMenuItem>
                            ) : null}
                            {resource.extensionId && canDelete ? (
                              <DropdownMenuItem
                                variant="destructive"
                                onClick={() =>
                                  void (resource.resolution === "missing" ||
                                  !resource.capabilities?.deleteSourceResource
                                    ? removeResource(resource)
                                    : removeStorageFile(resource))
                                }
                              >
                                {t("Delete")}</DropdownMenuItem>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null;
                    }}
                  />
                  </div>
                </div>
                {!browserLoading ? (
                  <AppDataPagination
                    total={total}
                    selectedCount={selectedItems.length}
                    page={page}
                    totalPages={Math.max(1, Math.ceil(total / pageSize))}
                    pageSize={pageSize}
                    pageSizeOptions={pageSizeOptions}
                    selection={batchSelection}
                    onPageChange={(value) => {
                      if (value === page) return;
                      setSelectedItemIds(new Set());
                      updateQuery({ page: value });
                    }}
                    onPageSizeChange={(value) => {
                      if (value === pageSize) return;
                      setSelectedItemIds(new Set());
                      updateQuery({ pageSize: value, page: 1 });
                    }}
                  />
                ) : null}
              </>
            ) : (
              <Empty className="min-h-80 rounded-md border">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <HardDrive />
                  </EmptyMedia>
                  <EmptyTitle>{t("No Asset providers")}</EmptyTitle>
                  <EmptyDescription>
                    {t("The current Service has no Asset provider drivers available.")}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </div>
        </div>
      </div>

      <FolderEditorDialog
        open={Boolean(directoryEditor)}
        onOpenChange={(open) => {
          if (!open) setDirectoryEditor(undefined);
        }}
        mode={directoryEditor?.directory ? "edit" : "create"}
        defaultValues={{ name: directoryName }}
        targetPath={
          directoryEditor?.directory
            ? "path" in directoryEditor.directory
              ? directoryEditor.directory.path
              : directoryPaths.get(directoryEditor.directory.id)
            : null
        }
        parentPath={
          assetDirectoryDriverBrowsesStorage(source?.directoryDriverKey ?? "")
            ? (directory ?? null)
            : directoryParentId === "root"
              ? null
              : (directoryPaths.get(directoryParentId) ?? null)
        }
        isPending={saveDirectory.isPending}
        onSubmit={(values) => saveDirectory.mutate(values.name)}
      />
      {source && provider && resourceEditor ? (
        <CmsAssetEditorSheet
          key={resourceEditor.key}
          open
          onOpenChange={(open) => {
            if (!open) setResourceEditor(undefined);
          }}
          source={source}
          provider={provider}
          resource={resourceEditor.resource}
          directories={allDirectories}
          currentDirectoryId={directoryId}
          siteId={siteId}
          onSaved={() => invalidateAssets()}
        />
      ) : null}
      {source && provider && providerImportOpen ? (
        <ProviderResourceImportDialog
          key={`import:${source.id}`}
          open
          onOpenChange={setProviderImportOpen}
          provider={provider}
          pending={importResources.isPending}
          onSubmit={(items) => importResources.mutate(items)}
        />
      ) : null}
      {assetResourceDriverAddress(source?.resourceDriverKey ?? "") === "storage" && mountKey ? (
        <FileUploadDialog
          key={mountKey}
          open={storageUploadOpen}
          onOpenChange={setStorageUploadOpen}
          createUploadTicket={issueUploadTicket}
          mountKey={mountKey}
          folderId={null}
          folderPath={directory ?? null}
          deliveryPathConflict="random-suffix"
          resolveDeliveryPathPrefix={cmsAssetStorageDeliveryPathPrefix}
          description={t("Uploaded files are automatically registered as CMS Assets.")}
          onUploaded={registerUploadedStorageFile}
          onSuccess={() => void refreshAssetBrowser()}
        />
      ) : null}
      {previewUi}
    </AccessPageGuard>
  );
}

function isDirectoryDescendant(
  candidate: CmsAssetDirectory,
  rootId: string,
  directories: readonly CmsAssetDirectory[],
) {
  if (candidate.id === rootId) return true;
  let parentId: string | null | undefined = candidate.parentId;
  while (parentId) {
    if (parentId === rootId) return true;
    parentId = directories.find((item) => item.id === parentId)?.parentId;
  }
  return false;
}

function directoryDepth(
  directory: CmsAssetDirectory,
  directories: readonly CmsAssetDirectory[],
) {
  let depth = 0;
  let parentId: string | null | undefined = directory.parentId;
  while (parentId) {
    depth += 1;
    parentId = directories.find((item) => item.id === parentId)?.parentId;
  }
  return depth;
}

function hasSelectedDirectoryAncestor(
  directory: AssetBrowserDirectory,
  selectedIds: ReadonlySet<string>,
  directories: readonly CmsAssetDirectory[],
) {
  if ("path" in directory) {
    const segments = directory.path.split("/");
    for (let index = segments.length - 1; index > 0; index -= 1) {
      if (selectedIds.has(segments.slice(0, index).join("/"))) return true;
    }
    return false;
  }
  let parentId: string | null | undefined = directory.parentId;
  while (parentId) {
    if (selectedIds.has(parentId)) return true;
    parentId = directories.find((item) => item.id === parentId)?.parentId;
  }
  return false;
}
