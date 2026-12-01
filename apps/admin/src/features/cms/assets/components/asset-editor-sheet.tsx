import { AppForm } from "@admin/common/form/form";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { HttpError } from "@admin/api/http/error";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { SheetView } from "@admin/common/ui/sheet-view";
import { TranslationControl, type TranslationControlHandle } from "@admin/features/internal/translation/public";
import {
  cmsAssetEditorMetadataPatch,
  cmsAssetEditorPersistsStorageEntry,
  cmsAssetEditorViewableAddress,
} from "../lib/editor-metadata";
import { cmsAssetStoredContentType } from "../lib/preview-mime";
import { assetTranslationKey } from "../lib/asset-translation";
import { cmsPosterAssetType, cmsStoredAssetRole } from "../../contract/asset-role.ts";
import type { CmsRecordStatus } from "../../contract/record-status.ts";
import { cmsVisibilities, type CmsVisibility } from "../../contract/visibility.ts";
import { formatAssetReference } from "../../contract/resource-ref.ts";
import type { CmsStoredAssetType } from "../../contract/asset-type.ts";
import { assetProviderEditsLinkCopy } from "../../contract/asset-driver.ts";
import { isPublicLinkHref, linkTranslationKey } from "../lib/site-link";
import { cmsApi } from "@admin/api/modules/cms";
import type { CmsAssetDirectory, CmsAssetProvider, CmsAssetResource, CmsAssetSource } from "../lib/asset";
import { t, msg } from "@admin/common/i18n";

const posterAssetReference = formatAssetReference(cmsPosterAssetType);

const posterAssetSchema = z.object({
  reference: z.literal(posterAssetReference),
  id: z.string().uuid(),
});

function editorSchemaFor(siteLink: boolean) {
  return z.object({
  publishedUrl: z.string(),
  titleOverride: siteLink
    ? z.string().trim().min(1, msg("Enter a title")).max(200, msg("Title must be 200 characters or fewer"))
    : z.string().trim().max(255, msg("Display name must be 255 characters or fewer")),
  address: siteLink
    ? z.string().min(1, msg("Enter a URL")).max(2048, msg("URL must be 2048 characters or fewer")).refine(isPublicLinkHref, msg("Enter an HTTPS URL"))
    : z.string().trim().max(2048, msg("URL must be 2048 characters or fewer")),
  remark: z.string().trim().max(500, msg("Remark must be 500 characters or fewer")),
  alt: z.string().trim().max(512, msg("Alternative text must be 512 characters or fewer")),
  width: z.number().int().min(1).nullable().optional(),
  height: z.number().int().min(1).nullable().optional(),
  durationSeconds: z.number().int().min(1).nullable().optional(),
  publishedAt: z.string(),
  poster: posterAssetSchema.nullable(),
  deliveryPath: z.string(),
  visibility: z.enum(cmsVisibilities),
  });
}
type EditorFields = z.infer<ReturnType<typeof editorSchemaFor>>;
type AssetEditorKind = CmsAssetEditorValue["type"];

const assetEditorTraits = {
  file: { sizable: false, temporal: false },
  image: { sizable: true, temporal: false },
  audio: { sizable: false, temporal: true },
  video: { sizable: true, temporal: true },
  link: { sizable: false, temporal: false },
} satisfies Record<AssetEditorKind, { sizable: boolean; temporal: boolean }>;

function assetEditorTrait(type: string) {
  const traits = Object.hasOwn(assetEditorTraits, type) ? assetEditorTraits[type as AssetEditorKind] : assetEditorTraits.file;
  return { ...traits, alt: cmsStoredAssetRole(type, "imageAlt") };
}

export type CmsAssetEditorValue = {
  resourceId: string;
  remark?: string | null;
  type: CmsStoredAssetType;
  titleOverride?: string;
  alt?: string;
  contentType?: string;
  width?: number | null;
  height?: number | null;
  durationSeconds?: number | null;
  publishedAt?: string | null;
  posterExtensionId?: string | null;
  directoryIds: readonly string[];
  status: CmsRecordStatus;
  logicalPath?: string;
  deliveryPath?: string;
  visibility?: CmsVisibility;
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  source: CmsAssetSource;
  provider: CmsAssetProvider;
  resource: CmsAssetResource;
  directories: readonly CmsAssetDirectory[];
  currentDirectoryId?: string;
  siteId: string;
  onSaved?: () => Promise<void> | void;
};

export function CmsAssetEditorSheet({
  open,
  onOpenChange,
  source,
  resource,
  siteId,
  onSaved,
}: Props) {
  const siteLink = assetProviderEditsLinkCopy(source.providerKey) || assetProviderEditsLinkCopy(resource.providerKey);
  const translations = useRef<TranslationControlHandle>(null);
  const [saving, setSaving] = useState(false);
  const savedRef = useRef<{ revision: number; storageUpdatedAt?: string } | null>(null);
  const completedRef = useRef(false);
  const resourceKey = resource.extensionId ?? resource.resourceId;
  const sessionRef = useRef(resourceKey);
  if (sessionRef.current !== resourceKey) {
    sessionRef.current = resourceKey;
    savedRef.current = null;
    completedRef.current = false;
  }
  const storageBacked = cmsAssetEditorPersistsStorageEntry(
    source.resourceDriverKey,
    resource.resolution,
  );
  const publishedUrl = cmsAssetEditorViewableAddress({
    resourceDriverKey: source.resourceDriverKey,
    resolution: resource.resolution,
    deliveryUrl: typeof resource.delivery?.url === "string" ? resource.delivery.url : undefined,
    resourceId: resource.resourceId,
  });
  const traits = assetEditorTrait(resource.assetType);
  const sizable = traits.sizable;
  const temporal = traits.temporal;
  const schema = useMemo(() => editorSchemaFor(siteLink), [siteLink]);
  const fields = useMemo<FormFieldSchema<EditorFields>[]>(
    () => [
      ...(publishedUrl && !siteLink
        ? ([
            {
              name: "publishedUrl",
              label: msg("Published URL"),
              type: "textarea",
              description: msg("Address used to deliver this asset. The source owns it, so it cannot be changed here."),
              props: { readOnly: true, rows: 2, className: "min-h-9 resize-none font-mono break-all" },
            },
          ] satisfies FormFieldSchema<EditorFields>[])
        : []),
      {
        name: "titleOverride",
        label: siteLink ? "Title" : msg("Display name override"),
        type: siteLink ? "input" : "textarea",
        required: siteLink,
        placeholder: siteLink ? "Link title" : msg("Use the source name when empty"),
        description: siteLink ? msg("Shown as the link text. Other supported languages are translated after this title is saved.") : msg("Only changes how this Asset is identified in CMS interfaces."),
        props: siteLink
          ? {
              ...(resource.extensionId
                ? {
                    endIcon: (
                      <TranslationControl
                        ref={translations}
                        size="sm"
                        className="h-6 gap-1 px-2 text-xs"
                        translationKey={linkTranslationKey(siteId, resource.extensionId)}
                      />
                    ),
                  }
                : {}),
            }
          : { rows: 2, className: "min-h-9 resize-none" },
      },
      ...(siteLink
        ? ([
            {
              name: "address",
              label: "URL",
              type: "input",
              required: true,
              placeholder: "https://example.com/docs",
            },
            {
              name: "remark",
              label: "Remark",
              type: "textarea",
              placeholder: msg("Optional note for editors"),
              props: { rows: 2, className: "min-h-9 resize-none" },
            },
          ] satisfies FormFieldSchema<EditorFields>[])
        : []),
      ...(traits.alt
        ? ([{
            name: "alt",
            label: msg("Default alternative text"),
            type: "textarea",
            description: msg("Optional fallback. Content-specific alternative text should be set where the image is used. Other supported languages are translated after this text is saved."),
            props: {
              rows: 2,
              className: "min-h-9 resize-none",
              ...(resource.extensionId
                ? {
                    endIcon: (
                      <TranslationControl
                        ref={translations}
                        size="sm"
                        className="h-6 gap-1 px-2 text-xs"
                        translationKey={assetTranslationKey(siteId, resource.extensionId)}
                      />
                    ),
                  }
                : {}),
            },
          }] satisfies FormFieldSchema<EditorFields>[])
        : []),
      ...(sizable
        ? ([
            {
              name: "width",
              label: msg("Width (px)"),
              type: "number",
              description: msg("Intrinsic width, used to reserve layout space and avoid content shift. Provide together with height."),
              props: { min: 1 },
            },
            {
              name: "height",
              label: msg("Height (px)"),
              type: "number",
              description: msg("Intrinsic height, used to reserve layout space and avoid content shift. Provide together with width."),
              props: { min: 1 },
            },
          ] satisfies FormFieldSchema<EditorFields>[])
        : []),
      ...(temporal
        ? ([
            {
              name: "durationSeconds",
              label: msg("Duration (seconds)"),
              type: "number",
              description: msg("Used for the SEO structured data duration field. Leave empty when unknown."),
              props: { min: 1 },
            },
            {
              name: "publishedAt",
              label: msg("Publish date"),
              type: "date-picker",
              description: msg("Used for the SEO structured data upload date. Leave empty when unknown."),
            },
            {
              name: "poster",
              label: msg("Poster"),
              type: "cms-asset",
              description: msg("Thumbnail image used for SEO structured data and as a video/audio preview. Must be an existing image Asset."),
              props: {
                resourceType: cmsPosterAssetType,
                ...(resource.extensionId
                  ? { excludeExtensionId: resource.extensionId }
                  : {}),
              },
            },
          ] satisfies FormFieldSchema<EditorFields>[])
        : []),
      ...(storageBacked
        ? ([
            {
              name: "deliveryPath",
              label: msg("Published path"),
              type: "textarea",
              description:
                msg("Storage-wide public path. Leave it empty when this file has no public path. Moving the file does not change this path."),
              props: { rows: 2, className: "min-h-9 resize-none font-mono break-all" },
            },
            {
              name: "visibility",
              label: "Visibility",
              type: "select",
              required: true,
              options: [
                { label: msg("Public"), value: "public" },
                { label: msg("Private"), value: "private" },
              ],
            },
          ] satisfies FormFieldSchema<EditorFields>[])
        : []),
    ],
    [publishedUrl, resource.assetType, resource.extensionId, siteId, siteLink, sizable, storageBacked, temporal],
  );
  const defaultValues = useMemo<EditorFields>(
    () => ({
      publishedUrl,
      titleOverride: resource.titleOverride ?? "",
      address: resource.resourceId ?? "",
      remark: resource.remark ?? "",
      alt: resource.alt ?? "",
      width: resource.width ?? null,
      height: resource.height ?? null,
      durationSeconds: resource.durationSeconds ?? null,
      publishedAt: resource.publishedAt ?? "",
      poster: resource.posterExtensionId
        ? { reference: posterAssetReference, id: resource.posterExtensionId }
        : null,
      deliveryPath: resource.deliveryPath ?? "",
      visibility: resource.visibility === "private" ? "private" : "public",
    }),
    [publishedUrl, resource],
  );

  async function persist(values: EditorFields) {
    if (!resource.extensionId || resource.revision == null) throw new Error(msg("This asset cannot be saved"));
    if (siteLink) {
      const title = values.titleOverride.trim();
      if (!title || title.length > 200) throw new Error(msg("Title must be 200 characters or fewer"));
      if (!isPublicLinkHref(values.address)) throw new Error(msg("Enter an HTTPS URL"));
    }
    const saved = await persistCmsAssetEditor(resource, values, {
      sizable,
      temporal,
      storageBacked,
      siteLink,
      revision: savedRef.current?.revision ?? resource.revision,
      storageUpdatedAt: savedRef.current?.storageUpdatedAt ?? resource.storageUpdatedAt,
    });
    savedRef.current = {
      revision: Number(saved.revision ?? savedRef.current?.revision ?? resource.revision),
      storageUpdatedAt: saved.storageUpdatedAt ?? savedRef.current?.storageUpdatedAt ?? resource.storageUpdatedAt,
    };
    return saved;
  }

  async function complete() {
    if (completedRef.current) return;
    completedRef.current = true;
    toast.success(t("CMS Asset metadata updated"));
    translations.current?.reload();
    await onSaved?.();
    onOpenChange(false);
  }

  async function handleSaveError(error: unknown, notify: boolean) {
    const message = error instanceof Error ? t(error.message) : t("Failed to save asset");
    if (notify) toast.error(message);
    const missing = error instanceof HttpError && error.status === 404;
    const stale = error instanceof HttpError && error.status === 409 && /revision conflict/i.test(error.message);
    if (missing || stale) {
      savedRef.current = null;
      await onSaved?.();
      onOpenChange(false);
    }
    if (!notify) throw new Error(message);
  }

  return (
    <>
      <SheetView
        open={open}
        onOpenChange={(next) => {
          if (!next) {
            if (savedRef.current && !completedRef.current) {
              completedRef.current = true;
              toast.success(t("CMS Asset metadata updated"));
              void onSaved?.();
            }
          }
          onOpenChange(next);
        }}
        title={t("Edit asset")}
        description={
          resource.resolution === "missing"
            ? t("The storage file is gone. Saving updates only the CMS record.")
            : siteLink
              ? t("Edit the title, address, and remark. The address is a site path or HTTPS URL.")
              : t("Edit metadata and delivery settings. Identity, file type and storage location are managed by the source.")
        }
      >
        <AppForm<EditorFields>
          key={`${resource.extensionId ?? resource.resourceId}:${resource.revision ?? 0}`}
          schema={schema}
          defaultValues={defaultValues}
          fields={fields}
          actions={assetActions()}
          disabled={saving}
          layout={{ columns: 1, maxWidth: "sm", align: "center" }}
          onSubmit={async (values) => {
            setSaving(true);
            try {
              await persist(values);
              await complete();
            } catch (error) {
              await handleSaveError(error, true);
            } finally {
              setSaving(false);
            }
          }}
        />
      </SheetView>
    </>
  );
}

function assetActions(): AppFormAction<EditorFields>[] {
  return [
    { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
    { key: "submit", label: "Save changes", loadingLabel: "Saving...", type: "submit" },
  ];
}

function editorValue(
  resource: CmsAssetResource,
  values: EditorFields,
  flags: { sizable: boolean; temporal: boolean; storageBacked: boolean; siteLink: boolean },
): CmsAssetEditorValue {
  return {
    resourceId: flags.siteLink ? values.address : resource.resourceId,
    type: resource.assetType,
    titleOverride: values.titleOverride.trim() || undefined,
    ...(flags.siteLink ? { remark: values.remark.trim() || null } : {}),
    ...(assetEditorTrait(resource.assetType).alt ? { alt: values.alt.trim() || undefined } : {}),
    contentType: cmsAssetStoredContentType(resource),
    ...(flags.sizable ? { width: values.width ?? null, height: values.height ?? null } : {}),
    ...(flags.temporal
      ? {
          durationSeconds: values.durationSeconds ?? null,
          publishedAt: values.publishedAt.trim() || null,
          posterExtensionId: values.poster?.id || null,
        }
      : {}),
    directoryIds: resource.directoryIds ?? [],
    status: resource.extensionStatus ?? "active",
    ...(flags.storageBacked
      ? {
          ...(resource.logicalPath ? { logicalPath: resource.logicalPath } : {}),
          ...(values.deliveryPath.trim() ? { deliveryPath: values.deliveryPath.trim() } : {}),
          visibility: values.visibility,
        }
      : {}),
  };
}

async function persistCmsAssetEditor(
  resource: CmsAssetResource,
  values: EditorFields,
  expected: {
    sizable: boolean;
    temporal: boolean;
    storageBacked: boolean;
    siteLink: boolean;
    revision: number;
    storageUpdatedAt?: string;
  },
) {
  const value = editorValue(resource, values, expected);
  const saved = expected.storageBacked
    ? await cmsApi.asset.storage.update({
        assetId: resource.extensionId,
        expectedRevision: expected.revision,
        expectedStorageUpdatedAt: expected.storageUpdatedAt,
        ...cmsAssetEditorMetadataPatch(value),
        ...(value.logicalPath ? { logicalPath: value.logicalPath } : {}),
        ...(value.deliveryPath ? { deliveryPath: value.deliveryPath } : {}),
        visibility: value.visibility,
      })
    : await cmsApi.asset.extension.update({ extensionId: resource.extensionId!,
        expectedRevision: expected.revision,
        ...cmsAssetEditorMetadataPatch(value),
        ...(expected.siteLink ? { resourceId: value.resourceId, remark: value.remark ?? null } : {}),
        type: value.type,
        contentType: value.contentType ?? null,
        ...(resource.resolution === "missing" ? {} : { directoryIds: value.directoryIds }),
      });
  return saved as CmsAssetResource;
}
