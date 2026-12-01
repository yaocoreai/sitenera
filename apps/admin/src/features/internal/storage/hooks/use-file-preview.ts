import { useState, useEffect, useMemo } from "react";
import type { FileItem } from "../lib/files";
import {
  isMediaMimeType,
  isPdfMimeType,
  isTextPreviewMimeType,
  mimeTypeEssence,
  toErrorMessage,
} from "../lib/files";
import {
  resolveManagedFileReadUrl,
  resolveManagedFileReadUrls,
  streamManagedFile,
} from "../lib/files-api";
import type { FilePreviewContentState } from "@admin/common/form/upload";
import { msg } from "@admin/common/i18n";

type MediaPreviewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; url: string }
  | { status: "error"; message: string };
type MediaPreviewResult =
  | { fileId?: string; status: "idle" }
  | { fileId: string; status: "loading" }
  | { fileId: string; status: "ready"; url: string }
  | { fileId: string; status: "error"; message: string };

function isVisualPreviewMimeType(mimeType: string) {
  const type = mimeTypeEssence(mimeType);
  return type.startsWith("image/") || type.startsWith("video/");
}

export function useFileVisualPreviewUrls(files: FileItem[]) {
  const [resolvedPreviewUrls, setResolvedPreviewUrls] = useState<
    Record<string, string>
  >({});
  const targetFiles = useMemo(
    () => files.filter((file) => isVisualPreviewMimeType(file.mimeType)),
    [files],
  );
  const targetFileIds = useMemo(
    () => new Set(targetFiles.map((file) => file.id)),
    [targetFiles],
  );
  const immediatePreviewUrls = useMemo(
    () =>
      Object.fromEntries(
        targetFiles.flatMap((file) =>
          file.url ? [[file.id, file.url] as const] : [],
        ),
      ),
    [targetFiles],
  );
  const filesNeedingResolve = useMemo(
    () => targetFiles.filter((file) => !file.url),
    [targetFiles],
  );

  useEffect(() => {
    if (filesNeedingResolve.length === 0) return;

    let active = true;

    async function loadPreviewUrls() {
      try {
        const urls = await resolveManagedFileReadUrls(filesNeedingResolve, {
          purpose: "preview",
        });

        if (!active) {
          return;
        }

        setResolvedPreviewUrls(urls);
      } catch {
        if (active) {
          setResolvedPreviewUrls({});
        }
      }
    }

    void loadPreviewUrls();

    return () => {
      active = false;
    };
  }, [filesNeedingResolve]);

  return useMemo(
    () =>
      Object.fromEntries(
        Object.entries({
          ...resolvedPreviewUrls,
          ...immediatePreviewUrls,
        }).filter(([fileId]) => targetFileIds.has(fileId)),
      ),
    [immediatePreviewUrls, resolvedPreviewUrls, targetFileIds],
  );
}

export function useFilePreview(previewFile: FileItem | null) {
  const [lightboxPreviewResult, setLightboxPreviewResult] =
    useState<FilePreviewContentState>({
      status: "idle",
    });
  const [mediaPreviewResult, setMediaPreviewResult] =
    useState<MediaPreviewResult>({ status: "idle" });

  useEffect(() => {
    if (!previewFile || !isMediaMimeType(previewFile.mimeType)) {
      return;
    }

    let active = true;
    const currentPreviewFile = previewFile;

    async function loadMediaPreview() {
      try {
        setMediaPreviewResult({
          fileId: currentPreviewFile.id,
          status: "loading",
        });
        const url = await resolveManagedFileReadUrl(currentPreviewFile, {
          purpose: "preview",
        });

        if (!active) {
          return;
        }

        setMediaPreviewResult({
          fileId: currentPreviewFile.id,
          status: "ready",
          url,
        });
      } catch (error) {
        if (!active) {
          return;
        }

        setMediaPreviewResult({
          fileId: currentPreviewFile.id,
          status: "error",
          message: toErrorMessage(error, msg("Failed to load preview")),
        });
      }
    }

    void loadMediaPreview();

    return () => {
      active = false;
    };
  }, [previewFile]);

  useEffect(() => {
    if (
      !previewFile ||
      isMediaMimeType(previewFile.mimeType) ||
      (!isPdfMimeType(previewFile.mimeType) &&
        !isTextPreviewMimeType(previewFile.mimeType))
    ) {
      return;
    }

    let active = true;
    let objectUrl: string | null = null;
    const currentPreviewFile = previewFile;

    async function loadPreview() {
      try {
        setLightboxPreviewResult({ status: "loading" });
        const blob = await streamManagedFile(currentPreviewFile, {
          purpose: "preview",
        });

        if (!active) {
          return;
        }

        if (isPdfMimeType(currentPreviewFile.mimeType)) {
          objectUrl = URL.createObjectURL(blob);
          setLightboxPreviewResult({ status: "pdf", objectUrl });
          return;
        }

        const content = await blob.text();

        if (!active) {
          return;
        }

        setLightboxPreviewResult({
          status: "text",
          content:
            content.length > 200000
              ? `${content.slice(0, 200000)}\n\n... truncated`
              : content,
        });
      } catch (error) {
        if (!active) {
          return;
        }

        setLightboxPreviewResult({
          status: "error",
          message: toErrorMessage(error, msg("Failed to load preview")),
        });
      }
    }

    void loadPreview();

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [previewFile]);

  const lightboxPreview = useMemo<FilePreviewContentState>(() => {
    if (!previewFile || isMediaMimeType(previewFile.mimeType)) {
      return { status: "idle" };
    }

    if (
      !isPdfMimeType(previewFile.mimeType) &&
      !isTextPreviewMimeType(previewFile.mimeType)
    ) {
      return { status: "unsupported" };
    }

    return lightboxPreviewResult;
  }, [lightboxPreviewResult, previewFile]);

  const mediaPreview = useMemo<MediaPreviewState>(() => {
    if (!previewFile || !isMediaMimeType(previewFile.mimeType)) {
      return { status: "idle" };
    }

    if (mediaPreviewResult.fileId !== previewFile.id) {
      return { status: "loading" };
    }

    if (mediaPreviewResult.status === "ready") {
      return { status: "ready", url: mediaPreviewResult.url };
    }

    if (mediaPreviewResult.status === "error") {
      return { status: "error", message: mediaPreviewResult.message };
    }

    return { status: "loading" };
  }, [mediaPreviewResult, previewFile]);

  return {
    lightboxPreviewResult,
    mediaPreview,
    setLightboxPreviewResult,
    lightboxPreview,
  };
}
