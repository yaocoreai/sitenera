import { useContext, useLayoutEffect } from "react";
import { z } from "zod";
import { ResourcePickerAgent, type PickerGuard } from "@admin/common/agent/picker";
import { agentActionKeyLimit, agentActionKeys } from "@admin/common/agent/action-keys";
import { takeAgentResultPage } from "@admin/common/agent/result-page";
import { definePageAction, type PageActionResult } from "@admin/common/agent/runtime";
import { OperationJournalContext, type OperationResult } from "@admin/common/agent/operations";
import { settlePickerRegistration } from "@admin/common/agent/picker-registration";
import { assetDirectoryDriverBrowsesStorage, assetResourceDriverAddress } from "../../contract/asset-driver.ts";
import { isCmsStoredAssetType } from "../../contract/resource-ref.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ClipboardPaste,
  Copy,
  FolderPlus,
  HardDrive,
  House,
  LayoutGrid,
  List,
  MoreHorizontal,
  Plus,
  Scissors,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateResolveCache } from "@admin/common/query/resolve-cached";
import { toast } from "sonner";
import { useAccess } from "@admin/common/access";
import { AppDataPagination } from "@admin/common/data";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { Button } from "@admin/common/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@admin/common/ui/empty";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { Input } from "@admin/common/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@admin/common/ui/breadcrumb";
import {
  AssetBrowserGrid,
  type AssetBrowserDirectory,
} from "./asset-browser-grid";
import { useCmsAssetPreview } from "./asset-preview";
import { AssetSourceSelect } from "./asset-source-select";
import { renderStorageResourcePreviewAction } from "./storage-resource-preview-action";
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
import { CmsAssetEditorSheet } from "./asset-editor-sheet";
import { copyPublishedAddressItem } from "./copy-published-address-item";
import {
  ProviderResourceImportDialog,
  type ImportedProviderResource,
} from "./provider-resource-import-dialog";
import {
  providerAttachesMissingPosters,
  providerPosterSourceUrl,
  type YoutubePosterTarget,
} from "../lib/poster-card";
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
import {
  cmsAssetSelectorAcceptsType,
  cmsAssetSelectorBrowseTypeForSource,
  cmsAssetSelectorSources,
} from "../lib/browser-query";
import {
  initialCmsAssetSelectorLocation,
  resolveCmsAssetSelectorPlace,
  writeCmsAssetSelectorLocation,
  type CmsAssetSelectorLocation,
} from "../lib/selector-location";
import { cmsApi } from "@admin/api/modules/cms";
import type { CmsAssetDirectory, CmsAssetProvider, CmsAssetResource, CmsAssetSource } from "../lib/asset";
import { t, msg } from "@admin/common/i18n";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (asset: CmsAssetResource) => void | boolean;
  onSelectMany?: (assets: CmsAssetResource[]) => void | boolean;
  multiple?: boolean;
  maximum?: number;
  pickerCurrent?: PickerGuard;
  readBackControl?: () => PageActionResult["readBackControl"];
  siteId: string;
  assetType?: CmsAssetResource["assetType"];
  assetTypes?: readonly string[];
  providerKeys?: readonly string[];
  includeSiteLink?: boolean;
  defaultProviderKey?: string;
  requireAddress?: boolean;
  excludeExtensionId?: string;
};
const pageSizeOptions = [50, 100, 150, 200];
const selectorKindDescription = {
  image: msg("Select an image file. Repeatable image fields use this same file type."),
  audio: msg("Select an audio file. Repeatable audio fields use this same file type."),
  video: msg("Select a video file. Repeatable video fields use this same file type."),
} as const;
const errorMessage = (error: unknown) =>
  error instanceof Error ? t(error.message) : t("Request failed");
type ResourceEditorState = { key: string; resource: CmsAssetResource };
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

export function CmsAssetSelectorSheet({
  open,
  onOpenChange,
  onSelect,
  onSelectMany,
  multiple = false,
  maximum = Infinity,
  pickerCurrent,
  readBackControl,
  siteId,
  assetType,
  assetTypes,
  providerKeys,
  includeSiteLink = false,
  defaultProviderKey,
  requireAddress = false,
  excludeExtensionId,
}: Props) {
  const locationCycle = `${open}:${siteId}:${assetType ?? ""}:${defaultProviderKey ?? ""}`;
  const pickerSession = useMemo(() => Symbol(), [locationCycle]);
  const initialPlace = () => open ? initialCmsAssetSelectorLocation(siteId, defaultProviderKey) : { providerKey: "" };
  const [trackedLocationCycle, setTrackedLocationCycle] = useState(locationCycle);
  const [place, setPlace] = useState<CmsAssetSelectorLocation>(initialPlace);
  const [keywordDraft, setKeywordDraft] = useState("");
  const [keyword, setKeyword] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(pageSizeOptions[0]!);
  const [selectedAssets, setSelectedAssets] = useState<
    Map<string, CmsAssetResource>
  >(new Map());
  const [selectedDirectories, setSelectedDirectories] = useState<
    Map<string, AssetBrowserDirectory>
  >(new Map());
  const [confirmAssetId, setConfirmAssetId] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const [viewMode, setViewMode] = useState<"grid" | "table">("grid");
  const [directoryEditor, setDirectoryEditor] =
    useState<DirectoryEditorState>();
  const [directoryName, setDirectoryName] = useState("");
  const [directoryParentId, setDirectoryParentId] = useState("root");
  const [resourceEditor, setResourceEditor] = useState<ResourceEditorState>();
  const [clipboard, setClipboard] = useState<AssetClipboard>();
  const [storageUploadOpen, setStorageUploadOpen] = useState(false);
  const uploadedAssets = useRef(new Map<string, CmsAssetResource>());
  const [providerImportOpen, setProviderImportOpen] = useState(false);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const journal = useContext(OperationJournalContext);
  const selectionLock = useRef(false);
  const latestSelection = useRef<{ open: boolean; key: string; valid: boolean; session: symbol }>(undefined);
  const alive = useRef(false);
  const directoryKeyScope = useRef({});
  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const { canAccessAction } = useAccess();
  const canCreate = canAccessAction("site.assets.create").allowed;
  const canUpdate = canAccessAction("site.assets.update").allowed;
  const canDelete = canAccessAction("site.assets.delete").allowed;
  const cycleChanged = trackedLocationCycle !== locationCycle;
  const placeNow = cycleChanged ? initialPlace() : place;
  const keywordNow = cycleChanged ? "" : keyword;
  const pageNow = cycleChanged ? 1 : page;
  if (cycleChanged) {
    setTrackedLocationCycle(locationCycle);
    setPlace(placeNow);
    setSelectedAssets(new Map());
    setSelectedDirectories(new Map());
    setConfirmAssetId(undefined);
    setKeywordDraft("");
    setKeyword("");
    setPage(1);
  }
  const sourcesQuery = useQuery({
    queryKey: ["cms-asset-sources", siteId],
    queryFn: () => cmsApi.asset.source.list({ siteId: siteId }),
    enabled: open && Boolean(siteId),
  });
  const sources = cmsAssetSelectorSources(
    (sourcesQuery.data ?? []) as readonly CmsAssetSource[],
    providerKeys,
    includeSiteLink,
  );
  const placed = resolveCmsAssetSelectorPlace(sources, placeNow);
  const source = placed.source;
  const directoryId = placed.directoryId;
  const directory = placed.directory;
  const catalogQuery = useQuery({
    queryKey: ["cms-asset-provider-catalog"],
    queryFn: () => cmsApi.asset.provider.list(),
    enabled: open,
  });
  const providers = (catalogQuery.data?.providers ??
    []) as readonly CmsAssetProvider[];
  const provider = source
    ? providers.find((item) => item.key === source.providerKey)
    : undefined;
  const browseType = cmsAssetSelectorBrowseTypeForSource(assetType, source?.providerKey);
  const browserQuery = useAssetBrowserQuery({
    source,
    directoryId,
    directory,
    keyword: keywordNow,
    type: browseType,
    page: pageNow,
    pageSize,
    enabled: open,
  });
  const assets = (
    (browserQuery.data?.items ?? []) as readonly CmsAssetResource[]
  ).filter(
    (asset) =>
      (!excludeExtensionId || asset.extensionId !== excludeExtensionId) &&
      (browseType === "all" || asset.assetType === browseType) &&
      (!assetTypes || assetTypes.includes(asset.assetType)),
  );
  const { openPreview, previewUi, isPreviewable } = useCmsAssetPreview(assets);
  const currentAssetMap = new Map(
    assets.map((asset) => [assetSelectionId(asset), asset]),
  );
  const directories = (browserQuery.data?.directories ?? []) as any[];
  const currentDirectoryMap = new Map<string, any>(
    directories.map((item) => ["id" in item ? item.id : item.path, item]),
  );
  const selectedItems = useMemo<AssetClipboardItem[]>(() => {
    const items: AssetClipboardItem[] = [];
    for (const directory of directories) {
      const id = "id" in directory ? directory.id : directory.path;
      if (selectedDirectories.has(id))
        items.push({ kind: "directory", id, directory });
    }
    for (const asset of assets) {
      const id = assetSelectionId(asset);
      if (selectedAssets.has(id))
        items.push({ kind: "resource", id, resource: asset });
    }
    return items;
  }, [assets, directories, selectedAssets, selectedDirectories]);
  const selectedItemIds = new Set(selectedItems.map((item) => item.id));
  const matchesSelectionType = (asset: CmsAssetResource) =>
    cmsAssetSelectorAcceptsType(assetType, asset.assetType) &&
    (!assetTypes || assetTypes.includes(asset.assetType)) &&
    (!requireAddress || (typeof asset.assetType === "string" && isCmsStoredAssetType(asset.assetType)));
  const keepMediaSelection = multiple && Boolean(assetTypes);
  const sourceForAsset = (asset: CmsAssetResource) => sources.find((item) => item.id === asset.sourceId);
  const canPickAsset = (asset: CmsAssetResource) =>
    (!excludeExtensionId || asset.extensionId !== excludeExtensionId) &&
    asset.resolution !== "missing" &&
    Boolean(asset.extensionId || (canCreate && asset.capabilities?.select && assetResourceDriverAddress(sourceForAsset(asset)?.resourceDriverKey ?? "") === "storage")) &&
    matchesSelectionType(asset) &&
    (!requireAddress ||
      (Boolean(asset.delivery?.url) && asset.extensionStatus !== "inactive"));
  const returnSelection = (assets: CmsAssetResource[]) => {
    const firstAsset = assets[0];
    if (!firstAsset || pickerCurrent?.() === false || !alive.current) return false;
    const applied = multiple && onSelectMany ? onSelectMany(assets) : onSelect(firstAsset);
    if (applied === false) return false;
    onOpenChange(false);
    return true;
  };
  const confirmedAssets = (() => {
    const pickable = assets.filter(
      (asset) =>
        selectedAssets.has(assetSelectionId(asset)) && canPickAsset(asset),
    );
    if (keepMediaSelection) return [...selectedAssets.values()].filter(canPickAsset);
    if (multiple) return pickable;
    const confirmed = confirmAssetId
      ? pickable.find((asset) => assetSelectionId(asset) === confirmAssetId)
      : undefined;
    if (confirmed) return [confirmed];
    return pickable.length === 1 ? pickable : [];
  })();
  const toggleItem = (id: string) => {
    const asset = currentAssetMap.get(id);
    const selectedDirectory = currentDirectoryMap.get(id);
    if (!asset && !selectedDirectory) return;
    if (asset) {
      const pickable = canPickAsset(asset);
      const selected = selectedAssets.has(id);
      if (!multiple && selected && pickable && confirmAssetId !== id) {
        setConfirmAssetId(id);
        return;
      }
      const next = new Map<string, CmsAssetResource>();
      for (const [assetId, selectedAsset] of selectedAssets) {
        if (keepMediaSelection || currentAssetMap.has(assetId)) next.set(assetId, selectedAsset);
      }
      if (selected) next.delete(id);
      else next.set(id, asset);
      if (!multiple) {
        const pickableIds = (assets: Map<string, CmsAssetResource>) =>
          new Set(
            [...assets]
              .filter(([, item]) => canPickAsset(item))
              .map(([assetId]) => assetId),
          );
        setConfirmAssetId(
          resolveConfirmAssetId(
            pickableIds(selectedAssets),
            pickableIds(next),
            confirmAssetId,
          ),
        );
      }
      setSelectedAssets(next);
      return;
    }
    setSelectedDirectories((current) => {
      const next = new Map<string, (typeof directories)[number]>();
      for (const [directoryId, directory] of current) {
        if (currentDirectoryMap.has(directoryId)) next.set(directoryId, directory);
      }
      if (next.has(id)) next.delete(id);
      else next.set(id, selectedDirectory!);
      return next;
    });
  };
  const changeSelectedItems = (ids: Set<string>) => {
    const pickableIds = (assets: Map<string, CmsAssetResource>) =>
      new Set(
        [...assets]
          .filter(([, asset]) => canPickAsset(asset))
          .map(([assetId]) => assetId),
      );
    const nextAssets = new Map(keepMediaSelection
      ? [...selectedAssets].filter(([id]) => !currentAssetMap.has(id))
      : []);
    for (const [id, asset] of currentAssetMap) {
      if (ids.has(id)) nextAssets.set(id, asset);
    }
    if (!multiple)
      setConfirmAssetId(
        resolveConfirmAssetId(
          pickableIds(selectedAssets),
          pickableIds(nextAssets),
          confirmAssetId,
        ),
      );
    setSelectedAssets(nextAssets);
    setSelectedDirectories(() => {
      const next = new Map<string, (typeof directories)[number]>();
      for (const [id, selectedDirectory] of currentDirectoryMap) {
        if (ids.has(id)) next.set(id, selectedDirectory);
      }
      return next;
    });
  };
  const allDirectories = (browserQuery.data?.allDirectories ??
    []) as CmsAssetDirectory[];
  const directoryPaths = useMemo(
    () => createCmsAssetDirectoryPathMap(allDirectories),
    [allDirectories],
  );
  const breadcrumbs = (browserQuery.data?.breadcrumbs ?? []) as any[];
  const total = browserQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const failed =
    (sourcesQuery.isError && sourcesQuery.data === undefined) ||
    (catalogQuery.isError && catalogQuery.data === undefined) ||
    (browserQuery.isError && browserQuery.data === undefined);
  const browserLoading = browserQuery.isLoading;
  const browserFailed = browserQuery.isError && browserQuery.data === undefined;
  const mountKey =
    source && typeof source.config.mountKey === "string"
      ? source.config.mountKey
      : undefined;
  const refreshBrowser = () => {
    void queryClient.invalidateQueries({ queryKey: ["cms-asset-browser"] });
  };
  const refreshResolvedAssets = () => {
    refreshBrowser();
    void invalidateResolveCache(queryClient, ["cms-asset"]);
  };
  const selectAddedAssets = (assets: Iterable<CmsAssetResource>) => {
    refreshResolvedAssets();
    returnSelection([...assets].filter((asset) => asset.extensionId && canPickAsset(asset)));
  };
  const viewedItems = browserQuery.data?.items as
    | readonly YoutubePosterTarget[]
    | undefined;
  useEffect(() => {
    const providerKey = source?.providerKey;
    if (!open || !siteId || !providerKey || !posterDirectoryName(providerKey)) return;
    void (async () => {
      const moved = await ensureProviderPosterFolder(siteId, providerKey);
      const attached =
        providerAttachesMissingPosters(providerKey) && viewedItems?.length
          ? await attachMissingProviderPosters(siteId, providerKey, viewedItems)
          : 0;
      if (moved > 0 || attached > 0) void refreshResolvedAssets();
    })();
  }, [open, siteId, source?.providerKey, viewedItems]);
  const addStorageResource = async (resource: CmsAssetResource) => {
    if (!source) return;
    try {
      const result = await cmsApi.asset.storage.ensure({ siteId, sourceId: source.id, storageEntryId: resource.resourceId });
      toast.success(
        result.created
          ? t("Storage file registered as a CMS Asset")
          : t("Storage Asset already registered"),
      );
      await refreshBrowser();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const registerResource = async (resource: CmsAssetResource) => {
    if (!source) return;
    try {
      await cmsApi.asset.extension.create({ sourceId: source.id,
        resourceId: resource.resourceId,
        type: resource.assetType,
        directoryIds: directoryId ? [directoryId] : [],
        status: "active",
      });
      toast.success(t("Provider resource added"));
      await refreshBrowser();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const rememberPlace = (next: CmsAssetSelectorLocation) => {
    setPlace(next);
    if (next.providerKey) writeCmsAssetSelectorLocation(siteId, next);
  };
  const selectSource = (value: string, refresh = false) => {
    const next = sources.find((item) => item.id === value);
    const providerKey = next?.providerKey ?? "";
    rememberPlace({ providerKey });
    setKeywordDraft("");
    setKeyword("");
    if (!keepMediaSelection) setSelectedAssets(new Map());
    setSelectedDirectories(new Map());
    setConfirmAssetId(undefined);
    setPage(1);
    if (refresh) void refreshBrowser();
  };
  const showPlace = (nextDirectoryId?: string, nextDirectory?: string) => {
    const providerKey = source?.providerKey ?? placeNow.providerKey;
    rememberPlace({
      providerKey,
      ...(nextDirectoryId ? { directoryId: nextDirectoryId } : {}),
      ...(nextDirectory ? { directory: nextDirectory } : {}),
    });
    if (!keepMediaSelection) setSelectedAssets(new Map());
    setSelectedDirectories(new Map());
    setConfirmAssetId(undefined);
    setPage(1);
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
  const createFolder = useMutation({
    mutationFn: async (name: string) => {
      if (!source) throw new Error(msg("Select an Asset source"));
      const folderName = name.trim();
      if (!folderName) throw new Error(msg("Enter a folder name"));
      return assetDirectoryDriverBrowsesStorage(source.directoryDriverKey)
        ? directoryEditor?.directory && "path" in directoryEditor.directory
          ? updateStorageFolder({
              mountKey,
              folderId: directoryEditor.directory.path,
              name: folderName,
            })
          : createStorageFolder({
              mountKey,
              name: folderName,
              parentId: directory ?? null,
              visibility: "public",
            })
        : directoryEditor?.directory && "id" in directoryEditor.directory
          ? cmsApi.asset.directory.update({ directoryId: directoryEditor.directory.id,
              name: folderName,
              parentId: directoryParentId === "root" ? null : directoryParentId,
              expectedRevision: directoryEditor.directory.revision,
            })
          : cmsApi.asset.directory.create({ sourceId: source.id,
              name: folderName,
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
      await refreshBrowser();
    },
    onError: (error) =>
      toast.error(
        error instanceof Error ? t(error.message) : t("Folder could not be created"),
      ),
  });
  const importResources = useMutation({
    mutationFn: async (items: ImportedProviderResource[]) => {
      if (!source) throw new Error(msg("Select an Asset source"));
      const item = items[0];
      if (!item) throw new Error(msg("No provider resource selected"));
      const thumbnailUrl = providerPosterSourceUrl(
        source.providerKey ?? "",
        item.resourceId,
        item.oembed?.thumbnailUrl,
      );
      const posterExtensionId = thumbnailUrl
        ? await resolveOEmbedPosterExtensionId(
            siteId,
            thumbnailUrl,
            source.providerKey ?? "",
          )
        : undefined;
      return cmsApi.asset.extension.create({ sourceId: source.id,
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
    onSuccess: (asset) => {
      toast.success(t("Resource added"));
      setProviderImportOpen(false);
      selectAddedAssets([asset]);
    },
    onError: (error) =>
      toast.error(
        error instanceof Error ? t(error.message) : t("Resource could not be added"),
      ),
  });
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
  const removeResource = async (resource: CmsAssetResource) => {
    const missingStorage = resource.resolution === "missing";
    const deleteSource =
      !missingStorage && Boolean(resource.capabilities?.deleteSourceResource);
    if (
      !resource.extensionId ||
      !resource.revision ||
      !(await confirm({
        title: deleteSource
          ? msg("Delete Storage file and CMS Asset?")
          : msg("Delete CMS Asset?"),
        description: missingStorage
          ? t("Storage file for “{title}” is missing. Delete the CMS Asset record? Referenced Assets cannot be deleted.", { title: resource.title })
          : deleteSource
            ? t("Permanently delete “{title}” from this Site Storage mount and remove its CMS Asset record? Referenced Assets cannot be deleted.", { title: resource.title })
            : t("Delete “{title}” from the CMS Asset library? The Storage file or third-party resource is retained. Referenced Assets cannot be deleted.", { title: resource.title }),
        variant: "destructive",
      }))
    )
      return;
    try {
      if (deleteSource) {
        if (!resource.storageUpdatedAt)
          throw new Error(msg("Storage entry revision is unavailable"));
        await cmsApi.asset.storage.delete({
          assetId: resource.extensionId,
          expectedRevision: resource.revision,
          expectedStorageUpdatedAt: resource.storageUpdatedAt,
          idempotencyKey: crypto.randomUUID(),
        });
      } else {
        await cmsApi.asset.extension.delete({ extensionId: resource.extensionId, idempotencyKey: crypto.randomUUID(),
          expectedRevision: resource.revision,
        });
      }
      setSelectedAssets((current) => {
        const next = new Map(current);
        next.delete(assetSelectionId(resource));
        return next;
      });
      setConfirmAssetId((current) =>
        current === assetSelectionId(resource) ? undefined : current,
      );
      toast.success(
        deleteSource
          ? t("Storage file and CMS Asset deleted")
          : t("CMS Asset deleted; source resource retained"),
      );
      refreshResolvedAssets();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const removeDirectory = async (item: AssetBrowserDirectory) => {
    const accepted = await confirm({
      title:
        "path" in item
          ? msg("Delete Storage directory?")
          : msg("Delete virtual directory?"),
      description:
        "path" in item
          ? t("Recursively delete “{path}” and all descendants? This cannot be undone.", { path: item.path })
          : t("Delete empty directory “{name}”?", { name: item.name }),
      variant: "destructive",
    });
    if (!accepted) return;
    try {
      if ("path" in item) await deleteStorageTree(item.path);
      else
        await cmsApi.asset.directory.delete({ directoryId: item.id,
          expectedRevision: item.revision,
        });
      setSelectedDirectories((current) => {
        const next = new Map(current);
        next.delete("id" in item ? item.id : item.path);
        return next;
      });
      toast.success(
        "path" in item
          ? t("Storage directory deleted")
          : t("Virtual directory deleted"),
      );
      if ("path" in item) refreshResolvedAssets();
      else refreshBrowser();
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
          !hasSelectedDirectoryAncestor(
            item.directory,
            directoryIds,
            allDirectories,
          ),
      );
      const virtualDirectories = selectedItems
        .filter(
          (item): item is Extract<AssetClipboardItem, { kind: "directory" }> =>
            item.kind === "directory" && "id" in item.directory,
        )
        .sort(
          (left, right) =>
            directoryDepth(
              right.directory as CmsAssetDirectory,
              allDirectories,
            ) -
            directoryDepth(left.directory as CmsAssetDirectory, allDirectories),
        );
      for (const item of resources) {
        const asset = item.resource;
        if (!asset.extensionId || !asset.revision) continue;
        if (asset.capabilities?.deleteSourceResource && asset.storageUpdatedAt) {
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
      setSelectedAssets(new Map());
      setSelectedDirectories(new Map());
      setConfirmAssetId(undefined);
      refreshResolvedAssets();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const openUpload = () => {
    uploadedAssets.current.clear();
    setStorageUploadOpen(true);
  };
  const clearPageSelection = () => {
    if (!keepMediaSelection) setSelectedAssets(new Map());
    setSelectedDirectories(new Map());
    setConfirmAssetId(undefined);
  };
  const showPage = (nextPage: number) => {
    if (nextPage === page) return;
    clearPageSelection();
    setPage(nextPage);
  };
  const showPageSize = (nextPageSize: number) => {
    if (nextPageSize === pageSize) return;
    clearPageSelection();
    setPageSize(nextPageSize);
    setPage(1);
  };
  const submitSearch = () => {
    const nextKeyword = keywordDraft.trim();
    if (nextKeyword !== keyword || page !== 1) clearPageSelection();
    setKeyword(nextKeyword);
    setPage(1);
  };
  const navigate = (item: (typeof directories)[number]) => {
    if ("id" in item) showPlace(item.id);
    else showPlace(undefined, item.path === "/" ? undefined : item.path);
  };
  const copyOrCut = (mode: FileClipboardMode, items: AssetClipboardItem[]) => {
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
      setSelectedDirectories(
        new Map(
          pasted.directoryIds.map((id) => [
            id,
            currentDirectoryMap.get(id) ??
              ({
                path: id,
                name: id.split("/").filter(Boolean).at(-1) ?? id,
              } as AssetBrowserDirectory),
          ]),
        ),
      );
      setSelectedAssets(
        new Map(
          pasted.resourceIds.map((id) => [
            id,
            currentAssetMap.get(id) ??
              ({
                extensionId: id,
                sourceId: source.id,
                resourceId: id,
                title: "",
              } as CmsAssetResource),
          ]),
        ),
      );
      setConfirmAssetId(
        !multiple && pasted.resourceIds.length === 1
          ? pasted.resourceIds[0]
          : undefined,
      );
      refreshBrowser();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const selectionKey = JSON.stringify([siteId, source?.id, directoryId, directory, pageNow, keywordNow, confirmedAssets.map(assetSelectionId)]);
  const validSelection = open && Boolean(source) && !browserLoading && !browserFailed &&
    confirmedAssets.length > 0 && confirmedAssets.length <= (multiple ? maximum : 1);
  useLayoutEffect(() => {
    latestSelection.current = { open, key: selectionKey, valid: validSelection, session: pickerSession };
  }, [open, selectionKey, validSelection, pickerSession]);
  const selectionIsCurrent = () => alive.current && latestSelection.current?.open === true &&
    latestSelection.current.session === pickerSession && latestSelection.current.key === selectionKey && latestSelection.current.valid && pickerCurrent?.() !== false;
  const applyExisting = () => selectionIsCurrent() && !selectionLock.current &&
    confirmedAssets.every((asset) => Boolean(asset.extensionId)) && returnSelection(confirmedAssets);

  const confirmSelection = async (signal?: AbortSignal): Promise<PageActionResult> => {
    if (!source || selectionLock.current || !selectionIsCurrent()) return { status: "unavailable" };
    if (confirmedAssets.every((asset) => asset.extensionId)) return { status: applyExisting() ? "ok" : "unavailable" };
    const attempt = journal?.start({
      name: "registerAndApply", description: "Register storage assets and apply their references.",
      target: { siteId, sourceId: source.id }, affects: "CMS Asset registration and the current picker draft.",
    });
    const report = (result: OperationResult): PageActionResult => {
      attempt?.report(result);
      return { status: "ok", output: attempt?.output(result) ?? result };
    };
    selectionLock.current = true;
    setConfirming(true);
    try {
      if (signal) {
        attempt?.report({ outcome: "awaiting_confirmation" });
        const registrationCount = confirmedAssets.filter((asset) => !asset.extensionId).length;
        const accepted = await confirm({
          title: t("Register selected files as Assets?"),
          description: t("{count} selected files will be registered before filling the draft.", { count: registrationCount }),
          confirmText: msg("Register and select"),
        }, signal);
        if (!accepted || signal.aborted || !selectionIsCurrent()) return report({ outcome: "cancelled" });
      }
      attempt?.report({ outcome: "running" });
      const result = await settlePickerRegistration(
        confirmedAssets, assetSelectionId,
        async (selected) => {
          if (selected.extensionId) return { value: selected, registration: "existing" };
          const selectedSource = sourceForAsset(selected);
          if (!selectedSource || assetResourceDriverAddress(selectedSource.resourceDriverKey) !== "storage" || !selected.capabilities?.select) {
            throw new Error(msg("Selected resource cannot be registered"));
          }
          const registered = await cmsApi.asset.storage.ensure({ siteId, sourceId: selectedSource.id, storageEntryId: selected.resourceId });
          return {
            value: registered.asset,
            registration: registered.created ? "registered" : "already_registered",
          };
        },
        (resolved) => {
          if (signal?.aborted) return { applied: false, issue: {
            code: "draft_apply_interrupted", message: "The request was interrupted before the selection was applied to the draft.",
          } };
          if (!selectionIsCurrent()) return { applied: false, issue: {
            code: "picker_target_changed", message: "The picker or parent draft is no longer current. The selection was not applied.",
          } };
          if (!resolved.every(canPickAsset)) return { applied: false, issue: {
            code: "asset_not_selectable", message: "At least one resolved asset no longer meets the picker requirements. The selection was not applied.",
          } };
          return returnSelection(resolved) ? { applied: true } : { applied: false, issue: {
            code: "draft_apply_rejected", message: "The parent did not accept the resolved selection.",
          } };
        },
      );
      if (result.data?.applied !== true) {
        toast.error(t("CMS Asset could not be registered or applied. Check the selected resources."));
      }
      refreshBrowser();
      return report(result);
    } finally {
      selectionLock.current = false;
      setConfirming(false);
    }
  };
  const candidate = (asset: CmsAssetResource) => ({
    id: assetSelectionId(asset), label: asset.title || asset.name || assetSelectionId(asset), kind: asset.assetType,
    requiresRegistration: !asset.extensionId,
  });
  const pickerSources = sources.map((item) => ({ id: item.id, label: item.label || item.id }));
  const pickerDirectories = directories.flatMap((item) => {
    const id = "id" in item ? item.id : item.path;
    return typeof id === "string" && id ? [{ id, label: item.name ?? item.path ?? "" }] : [];
  });
  function listPickerPlaces(items: readonly { id: string; label: string }[], description: string) {
    return definePageAction({
      readOnly: true, description,
      input: z.strictObject({ offset: z.number().int().min(0).optional() }),
      run: ({ offset = 0 }) => {
        const page = takeAgentResultPage(items.slice(offset, offset + 30).map((item) => ({
          ...item, label: item.label.slice(0, 180),
        })), 0, 30, 20_000).items;
        const end = offset + page.length;
        return { status: "ok", output: { items: page, nextOffset: end < items.length ? end : null } };
      },
    });
  }
  const batchSelection = source
    ? {
        count: selectedItems.length,
        onClear: () => {
          setSelectedAssets(new Map());
          setSelectedDirectories(new Map());
          setConfirmAssetId(undefined);
        },
        actions: [
          {
            key: "copy",
            label: "Copy",
            icon: <Copy className="size-4" />,
            onClick: () => {
              copyOrCut("copy", selectedItems);
              setSelectedAssets(new Map());
              setSelectedDirectories(new Map());
              setConfirmAssetId(undefined);
            },
          },
          {
            key: "cut",
            label: "Cut",
            icon: <Scissors className="size-4" />,
            onClick: () => {
              copyOrCut("move", selectedItems);
              setSelectedAssets(new Map());
              setSelectedDirectories(new Map());
              setConfirmAssetId(undefined);
            },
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
    <>
      <PageSheet
        open={open}
        agentClose={{ blocked: () => confirming ? "form_busy" : confirmedAssets.length ? "unsaved_form_draft" : undefined }}
        onOpenChange={onOpenChange}
        size="browser"
        title={t("Select CMS Asset")}
        description={
          assetType && assetType in selectorKindDescription
            ? t(selectorKindDescription[assetType as keyof typeof selectorKindDescription])
            : t("Browse any Asset source and select a resource. Listing and Storage Add/Delete actions match the Assets management page.")
        }
        bodyClassName="flex flex-col gap-3 px-4"
        footerClassName="justify-end"
        footer={(
          <>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("Cancel")}</Button>
            <Button
              type="button"
              disabled={!validSelection || confirming}
              onClick={() => void confirmSelection()}
            >
              {confirming
                ? t("Registering…")
                : confirmedAssets.length > 1
                  ? t("Confirm {length} selections", { length: confirmedAssets.length })
                  : t("Confirm selection")}
            </Button>
          </>
        )}
      >
        <ResourcePickerAgent
          kind="asset" target={{ siteId, sourceId: source?.id ?? null, directoryId: directoryId ?? null,
            page: pageNow, totalPages, keyword: keywordNow, assetType: assetType ?? null,
            sourceCount: pickerSources.length, directoryCount: pickerDirectories.length,
          }}
          status={failed ? "error" : !source || browserQuery.isFetching || confirming ? "loading" : "ready"}
          scope="page" multiple={multiple && Boolean(onSelectMany)} maximum={maximum}
          candidates={assets.filter(canPickAsset).map(candidate)} selected={confirmedAssets.map(candidate)}
          current={pickerCurrent} canApply={validSelection} setSelection={(ids) => changeSelectedItems(new Set(ids))}
          apply={applyExisting} register={confirmSelection} readBackControl={readBackControl}
          pagination={!confirming && source ? { page: pageNow, totalPages, changePage: showPage, clearsSelection: !keepMediaSelection } : undefined}
          canCancel={!confirming} cancel={() => onOpenChange(false)}
          browse={confirming ? {} : () => {
            const directoryKeys = agentActionKeys(directoryKeyScope.current, "@directory:", pickerDirectories.map(({ id }) => id));
            return {
              listSources: listPickerPlaces(pickerSources, "Read available asset sources. Use nextOffset to continue."),
              listDirectories: listPickerPlaces(pickerDirectories.map((item) => ({ ...item, id: directoryKeys.reference(item.id) })),
                "Read directories in the current asset view. Use the listed IDs to open directories and nextOffset to continue."),
              search: definePageAction({
                interfaceOnly: true, description: "Search the current asset source. Search clears this page's selection.",
                input: z.strictObject({ keyword: z.string().trim().max(200) }),
                run: ({ keyword }) => { clearPageSelection(); setKeywordDraft(keyword); setKeyword(keyword); setPage(1); return { status: "ok" }; },
              }),
              selectSource: definePageAction({
                interfaceOnly: true, description: "Switch to an available asset source.",
                input: z.strictObject({ id: z.string().min(1).max(256) }),
                run: ({ id }) => { if (!sources.some((item) => item.id === id)) return { status: "unavailable" }; selectSource(id); return { status: "ok" }; },
              }),
              openDirectory: definePageAction({
                interfaceOnly: true, description: "Open a listed directory. Omit its ID to go to the source root.",
                input: z.strictObject({ id: z.string().min(1).max(agentActionKeyLimit).optional() }),
                run: ({ id }) => {
                  const directoryKey = id ? directoryKeys.resolve(id) : undefined;
                  const destination = directoryKey ? currentDirectoryMap.get(directoryKey) : undefined;
                  if (id && !destination) return { status: "unavailable" };
                  if (destination) navigate(destination);
                  else showPlace();
                  return { status: "ok" };
                },
              }),
            };
          }}
        />
        <div className="flex shrink-0 items-center gap-2 rounded-md border px-3 py-1">
          <Breadcrumb className="min-w-0 flex-1">
            <BreadcrumbList>
              <BreadcrumbItem>
                {source ? (
                  <AssetSourceSelect
                    sourceId={source.id}
                    sources={sources}
                    onValueChange={selectSource}
                  />
                ) : (
                  <BreadcrumbPage>{t("Asset")}</BreadcrumbPage>
                )}
              </BreadcrumbItem>
              {source ? (
                <>
                  <BreadcrumbSeparator />
                  <BreadcrumbItem>
                    <BreadcrumbLink
                      className="cursor-pointer"
                      aria-label={t("Asset source root")}
                      title={t("Asset source root")}
                      onClick={() => selectSource(source.id, true)}
                    >
                      <House className="size-4" />
                    </BreadcrumbLink>
                  </BreadcrumbItem>
                  {breadcrumbs
                    .filter((item) => item.name !== "/")
                    .map((item, index, values) => (
                      <BreadcrumbDirectory
                        key={item.id ?? item.path ?? `${item.name}-${index}`}
                        item={item}
                        current={index === values.length - 1}
                        onNavigate={() => {
                          showPlace(
                            item.id ?? undefined,
                            item.path && item.path !== "/" ? item.path : undefined,
                          );
                        }}
                      />
                    ))}
                </>
              ) : null}
            </BreadcrumbList>
          </Breadcrumb>
          {source ? (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant={viewMode === "grid" ? "secondary" : "ghost"}
              size="sm"
              className="size-7 px-0"
              aria-label={t("Grid view")}
              onClick={() => setViewMode("grid")}
            >
              <LayoutGrid className="size-4" />
            </Button>
            <Button
              type="button"
              variant={viewMode === "table" ? "secondary" : "ghost"}
              size="sm"
              className="size-7 px-0"
              aria-label={t("Table view")}
              onClick={() => setViewMode("table")}
            >
              <List className="size-4" />
            </Button>
          </div>
          ) : null}
        </div>
        {!source &&
        ((sourcesQuery.data === undefined &&
          (sourcesQuery.isLoading || sourcesQuery.isFetching)) ||
          (catalogQuery.data === undefined &&
            (catalogQuery.isLoading || catalogQuery.isFetching))) ? (
          <div className="rounded-md border p-6 text-sm text-muted-foreground">
            {t("Loading CMS Asset data…")}</div>
        ) : !source && failed ? (
          <div className="flex flex-col items-start gap-3 rounded-md border border-destructive/40 p-6 text-sm text-destructive">
            <p>{t("CMS Asset data could not be loaded.")}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void sourcesQuery.refetch();
                void catalogQuery.refetch();
                void browserQuery.refetch();
              }}
            >
              {t("Try again")}</Button>
          </div>
        ) : !source ? (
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
        ) : (
        <>
        <div className="flex shrink-0 flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-wrap items-center justify-center gap-2 md:justify-start">
            {canCreate &&
            source?.capabilities.registerResource &&
            source.status === "active" ? (
              <Button
                type="button"
                size="sm"
                onClick={() =>
                  assetResourceDriverAddress(source.resourceDriverKey) === "storage"
                    ? void openUpload()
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
            {canCreate && source?.capabilities.createDirectory ? (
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
            <div className="flex w-full min-w-0 max-w-[320px] items-center gap-2 md:w-auto">
              <Input
                className="h-8 w-full min-w-0 max-w-[280px] md:w-[280px]"
                value={keywordDraft}
                onChange={(event) => setKeywordDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  submitSearch();
                }}
                placeholder={t("Search current folder and subfolders")}
              />
              <Button
                type="button"
                size="sm"
                className="size-8 shrink-0 px-0"
                aria-label={t("Search")}
                onClick={submitSearch}
              >
                <Search className="size-4" />
              </Button>
            </div>
          </div>
        </div>
        <div>
          <div className="py-3">
            <AssetBrowserGrid
              viewMode={viewMode}
              sources={[]}
              directories={directories}
              resources={assets}
              selectedItemIds={selectedItemIds}
              cutItemIds={
                clipboard?.mode === "move" && clipboard.sourceId === source?.id
                  ? new Set(clipboard.items.map((item) => item.id))
                  : undefined
              }
              selectableKinds={["resource"]}
              directorySelection="corner"
              confirmItemId={multiple ? undefined : confirmAssetId}
              resourceSelectable={matchesSelectionType}
              batchOnlyItemIds={
                new Set(
                  [...selectedAssets]
                    .filter(([, asset]) => !canPickAsset(asset))
                    .map(([id]) => id),
                )
              }
              onToggleItem={toggleItem}
              onSelectedItemIdsChange={changeSelectedItems}
              loading={browserLoading}
              error={browserFailed}
              errorMessage={
                browserQuery.error
                  ? errorMessage(browserQuery.error)
                  : sourcesQuery.error
                    ? errorMessage(sourcesQuery.error)
                    : catalogQuery.error
                      ? errorMessage(catalogQuery.error)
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
                clipboard?.sourceId === source?.id ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void pasteClipboard()}
                  >
                    {t("Paste")}</Button>
                ) : undefined
              }
              onOpenDirectory={navigate}
              onSelectResource={(asset) =>
                toggleItem(assetSelectionId(asset))
              }
              renderResourcePreviewAction={(resource) =>
                renderStorageResourcePreviewAction({
                  resource,
                  resourceDriverKey: source?.resourceDriverKey,
                  canCreate,
                  canDelete,
                  onAdd: (item) => void addStorageResource(item),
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
                    <DropdownMenuItem onClick={() => navigate(item)}>
                      {t("Open")}</DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() =>
                        copyOrCut("copy", [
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
                        copyOrCut("move", [
                          {
                            kind: "directory",
                            id: "id" in item ? item.id : item.path,
                            directory: item,
                          },
                        ])
                      }
                    >
                      {t("Cut")}</DropdownMenuItem>
                    {clipboard?.sourceId === source?.id ? (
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
                            "id" in item ? (item.parentId ?? "root") : "root",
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
                  resourceDriverKey: source?.resourceDriverKey,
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
                          copyOrCut("copy", [
                            {
                              kind: "resource",
                              id: assetSelectionId(resource),
                              resource,
                            },
                          ])
                        }
                      >
                        {t("Copy")}</DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() =>
                          copyOrCut("move", [
                            {
                              kind: "resource",
                              id: assetSelectionId(resource),
                              resource,
                            },
                          ])
                        }
                      >
                        {t("Cut")}</DropdownMenuItem>
                      {clipboard?.sourceId === source?.id ? (
                        <DropdownMenuItem
                          onClick={() => void pasteClipboard()}
                        >
                          {t("Paste")}</DropdownMenuItem>
                      ) : null}
                      {!resource.extensionId &&
                      canCreate &&
                      (assetResourceDriverAddress(source?.resourceDriverKey ?? "") === "storage" ||
                        resource.capabilities?.select) ? (
                        <DropdownMenuItem
                          onClick={() =>
                            assetResourceDriverAddress(source?.resourceDriverKey ?? "") === "storage"
                              ? void addStorageResource(resource)
                              : void registerResource(resource)
                          }
                        >
                          {t("Add to assets")}</DropdownMenuItem>
                      ) : null}
                      {resource.extensionId &&
                      canUpdate &&
                      resource.capabilities?.editCmsMetadata ? (
                        <DropdownMenuItem
                          onClick={() =>
                            setResourceEditor({
                              key:
                                resource.extensionId ??
                                `${resource.sourceId}:${resource.resourceId}`,
                              resource,
                            })
                          }
                        >
                          {t("Edit")}</DropdownMenuItem>
                      ) : null}
                      {canDelete && resource.extensionId ? (
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => void removeResource(resource)}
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
        {source && !browserLoading ? (
          <AppDataPagination
            total={total}
            selectedCount={selectedItems.length}
            page={page}
            totalPages={totalPages}
            pageSize={pageSize}
            pageSizeOptions={pageSizeOptions}
            selection={batchSelection}
            onPageChange={showPage}
            onPageSizeChange={showPageSize}
          />
        ) : null}
        </>
        )}
      </PageSheet>
      <FolderEditorDialog
        open={Boolean(directoryEditor)}
        onOpenChange={(next) => {
          if (!next) setDirectoryEditor(undefined);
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
        isPending={createFolder.isPending}
        onSubmit={(values) => createFolder.mutate(values.name)}
      />
      {source && provider && resourceEditor ? (
        <CmsAssetEditorSheet
          key={resourceEditor.key}
          open
          onOpenChange={(next) => {
            if (!next) setResourceEditor(undefined);
          }}
          source={source}
          provider={provider}
          resource={resourceEditor.resource}
          directories={allDirectories}
          currentDirectoryId={directoryId}
          siteId={siteId}
          onSaved={() => refreshResolvedAssets()}
        />
      ) : null}
      {source && provider && providerImportOpen ? (
        <ProviderResourceImportDialog
          key={`selector-import:${source.id}`}
          open
          onOpenChange={setProviderImportOpen}
          provider={provider}
          pending={importResources.isPending}
          onSubmit={(items) => importResources.mutate(items)}
        />
      ) : null}
      {assetResourceDriverAddress(source?.resourceDriverKey ?? "") === "storage" && mountKey ? (
        <FileUploadDialog
          key={`selector-upload:${mountKey}`}
          open={storageUploadOpen}
          onOpenChange={setStorageUploadOpen}
          createUploadTicket={issueUploadTicket}
          mountKey={mountKey}
          folderId={null}
          folderPath={directory ?? null}
          deliveryPathConflict="random-suffix"
          resolveDeliveryPathPrefix={cmsAssetStorageDeliveryPathPrefix}
          description={t("Uploaded files are automatically registered as CMS Assets.")}
          onUploaded={async (file) => {
            const { asset } = await cmsApi.asset.storage.ensure({
              siteId,
              sourceId: source.id,
              storageEntryId: file.id,
            });
            uploadedAssets.current.set(asset.extensionId, asset);
          }}
          onSuccess={(allSucceeded) => {
            if (!allSucceeded) {
              refreshResolvedAssets();
              return;
            }
            setStorageUploadOpen(false);
            selectAddedAssets(uploadedAssets.current.values());
          }}
        />
      ) : null}
      {previewUi}
    </>
  );
}

function BreadcrumbDirectory({
  item,
  current,
  onNavigate,
}: {
  item: { id?: string; path?: string; name: string };
  current: boolean;
  onNavigate: () => void;
}) {
  return (
    <>
      <BreadcrumbSeparator />
      <BreadcrumbItem>
        {current ? (
          <BreadcrumbPage>{item.name}</BreadcrumbPage>
        ) : (
          <BreadcrumbLink className="cursor-pointer" onClick={onNavigate}>
            {item.name}
          </BreadcrumbLink>
        )}
      </BreadcrumbItem>
    </>
  );
}

function resolveConfirmAssetId(
  previousIds: ReadonlySet<string>,
  nextIds: ReadonlySet<string>,
  current: string | undefined,
) {
  const added = [...nextIds].filter((id) => !previousIds.has(id));
  if (added.length === 1) return added[0];
  if (current && nextIds.has(current)) return current;
  if (added.length > 1) return added[added.length - 1];
  if (nextIds.size === 1) return [...nextIds][0];
  return undefined;
}

function assetSelectionId(asset: CmsAssetResource) {
  return asset.extensionId ?? `${asset.sourceId}:${asset.resourceId}`;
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
