import { AppForm } from "@admin/common/form/form";
import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import {
  isNotFound,
  isRevisionConflict,
  readValidationErrorIssues,
} from "@admin/api/http/error-details";
import { cmsApi } from "@admin/api/modules/cms";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import {
  buildManifestCreatePayload,
  buildManifestFormValues,
  buildManifestUpdatePayload,
  createEmptyManifestFormValues,
  hasManifestFormChanges,
  parseManifestJson,
  toErrorMessage,
  toManifestErrorMessage,
  type ManifestFormValues,
  type ManifestRow,
  type ManifestSiteRow,
} from "../lib/manifest";
import { ManifestContentActions } from "./manifest-content-control";
import { manifestContentControls } from "../../form/cms-feature-form-controls";
import { t, msg } from "@admin/common/i18n";

const manifestFormSchema = z.object({
  manifestJsonText: z
    .string()
    .min(1, msg("Enter manifest JSON"))
    .superRefine((value, context) => {
      try {
        parseManifestJson(value);
      } catch (error) {
        context.addIssue({
          code: "custom",
          message: toErrorMessage(error, msg("Enter valid manifest JSON")),
        });
      }
    }),
});

function createActions(mode: "create" | "edit", canSubmit: boolean): AppFormAction<ManifestFormValues>[] {
  if (!canSubmit) return [];
  return [
    { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
    {
      key: "submit",
      label: mode === "create" ? msg("Create manifest") : "Save changes",
      type: "submit",
      loadingLabel: mode === "create" ? msg("Creating...") : "Saving...",
    },
  ];
}

export function ManifestForm({
  site,
  manifest,
  canUpdate = true,
}: {
  site: ManifestSiteRow;
  manifest?: ManifestRow;
  canUpdate?: boolean;
}) {
  const queryClient = useQueryClient();
  const mode = manifest ? "edit" : "create";
  const canSubmit = mode === "create" || canUpdate;
  const initialValues = useMemo(
    () => (manifest ? buildManifestFormValues(manifest) : createEmptyManifestFormValues()),
    [manifest],
  );
  const fields = useMemo<FormFieldSchema<ManifestFormValues>[]>(
    () => [
      {
        name: "manifestJsonText",
        label: msg("Manifest JSON"),
        type: "manifest-content",
        required: true,
        disabled: !canSubmit,
        description:
          msg("Template variables use the same Site field syntax as Theme Datas manifests."),
        props: { site },
      },
    ],
    [canSubmit, site],
  );
  const mutation = useMutation({
    mutationFn: async (values: ManifestFormValues) => {
      if (!manifest) {
        return { changed: true as const, manifest: await cmsApi.manifest.create({ siteId: site.id, ...buildManifestCreatePayload(values) }) };
      }
      if (!hasManifestFormChanges(manifest, values)) return { changed: false as const, manifest };
      return {
        changed: true as const,
        manifest: await cmsApi.manifest.update({ templateId: manifest.id, ...buildManifestUpdatePayload(values, manifest.revision) }),
      };
    },
    onSuccess: async (result) => {
      if (!result.changed) {
        toast.info(t("No changes to save"));
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["cms", "manifests", site.id] });
      toast.success(mode === "create" ? t("Manifest created") : t("Manifest updated"));
    },
    onError: async (error) => {
      if (isRevisionConflict(error) || isNotFound(error)) {
        await queryClient.invalidateQueries({ queryKey: ["cms", "manifests", site.id] });
      }
      if (readValidationErrorIssues(error).length) return;
      toast.error(toManifestErrorMessage(error, msg("Failed to save manifest")));
    },
  });

  return (
    <AppForm<ManifestFormValues>
      key={manifest ? `manifest-${manifest.id}-${manifest.revision}` : `manifest-create-${site.id}`}
      schema={manifestFormSchema}
      defaultValues={initialValues}
      fields={fields}
      controls={manifestContentControls.controls}
      actions={createActions(mode, canSubmit)}
      disabled={mutation.isPending}
      layout={{ columns: 1, maxWidth: "xl", align: "center" }}
      renderFieldActionBefore={(fieldSchema) =>
        fieldSchema.type === "manifest-content" ? (
          <ManifestContentActions fieldSchema={fieldSchema} disabled={mutation.isPending || !canSubmit} />
        ) : null
      }
      onSubmit={(values) => mutation.mutateAsync(values)}
      onSubmitError={mapManifestSubmitError}
    />
  );
}

function mapManifestSubmitError(error: unknown) {
  const issues = readValidationErrorIssues(error);
  if (issues.length) {
    return issues.map((issue) => ({
      path: (issue.path === "manifestJson" || issue.path.startsWith("manifestJson.")
        ? "manifestJsonText"
        : issue.path) as keyof ManifestFormValues,
      type: issue.code,
      message: issue.message,
    }));
  }
  const message = toManifestErrorMessage(error, "");
  if (message && message !== (error instanceof Error ? error.message : "")) {
    return {
      path: "root" as const,
      type: "submit",
      message,
    };
  }
  return undefined;
}
