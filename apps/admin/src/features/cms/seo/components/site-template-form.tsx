import { AppForm } from "@admin/common/form/form";
import { useMemo, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { FieldValues } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import type { CmsSeoSite } from "@admin/api/modules/cms-seo";
import {
  isNotFound,
  isRevisionConflict,
  readValidationErrorIssues,
} from "@admin/api/http/error-details";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { seoRecipeEditorDescription, seoRecipeEditorLabel, seoSheetEditorMinHeight } from "../lib/seo-form";
import { parseSeoContent, stringifySeoContent } from "../lib/seo-template";
import { SiteTemplateJsonActions } from "./site-template-json-actions";
import { cmsApi } from "@admin/api/modules/cms";
import { t, msg } from "@admin/common/i18n";

import { TranslationControl, type TranslationControlHandle } from "@admin/features/internal/translation/public";

type PaginationValues = { urlFormat: "query" | "path"; title: string; description: string };
export type SeoSiteSection = "head" | "robots" | "pagination";

export type SeoSiteDrafts = {
  head?: string;
  robots?: string;
  pagination?: PaginationValues;
};

type HeadValues = { contentText: string };
type RobotsValues = { robotsTxt: string };

function normalizedRobotsTxt(value: string) {
  if (!value.trim()) return "";
  return value.endsWith("\n") ? value : `${value}\n`;
}

function headRecipeError(value: string) {
  if (!value.trim()) return msg("Enter the head recipe");
  try {
    parseSeoContent(value);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : msg("Enter valid recipe JSON");
  }
}

function robotsTxtError(value: string) {
  const normalized = normalizedRobotsTxt(value);
  if (!normalized) return msg("Enter robots.txt");
  if (normalized.length > 8000) return msg("Use at most 8000 characters");
  return undefined;
}

const headSchema = z.object({
  contentText: z.string().superRefine((value, context) => {
    const message = headRecipeError(value);
    if (!message) return;
    context.addIssue({ code: "custom", message });
  }),
});

const robotsSchema = z.object({
  robotsTxt: z.string().superRefine((value, context) => {
    const message = robotsTxtError(value);
    if (!message) return;
    context.addIssue({ code: "custom", message });
  }),
});

const codeProps = {
  tabSize: 2,
  wordWrap: true,
  expandable: false,
} as const;

function formActions<TValues extends FieldValues>(
  canUpdate: boolean,
  onReset: AppFormAction<TValues>["onClick"],
): AppFormAction<TValues>[] {
  if (!canUpdate) return [];
  return [
    { key: "reset", label: msg("Reset"), type: "button", variant: "outline", onClick: onReset },
    { key: "submit", label: "Save changes", type: "submit", loadingLabel: "Saving..." },
  ];
}

function useSaveSeoSite(record: CmsSeoSite, onSaved: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { changed: boolean; content: unknown; robotsTxt: string }) => {
      if (!input.changed) return { changed: false as const };
      const saved = await cmsApi.seo.site.update({
        expectedRevision: record.revision,
        content: input.content,
        robotsTxt: input.robotsTxt,
      });
      return { changed: true as const, saved };
    },
    onSuccess: (result) => {
      if (!result.changed) {
        toast.info(t("No changes to save"));
        return;
      }
      onSaved();
      queryClient.setQueryData(["cms", "seo", "site"], result.saved);
      toast.success(t("Site template saved"));
    },
    onError: async (error) => {
      if (isRevisionConflict(error) || isNotFound(error)) {
        await queryClient.invalidateQueries({ queryKey: ["cms", "seo", "site"] });
      }
      if (readValidationErrorIssues(error).length) return;
      toast.error(error instanceof Error ? t(error.message) : t("Site template could not be saved"));
    },
  });
}

export function SiteTemplateForm({
  siteId,
  record,
  canUpdate,
  section,
  drafts,
}: {
  siteId: string;
  record: CmsSeoSite;
  canUpdate: boolean;
  section: SeoSiteSection;
  drafts: { current: SeoSiteDrafts };
}) {
  if (section === "pagination") {
    return <PaginationForm record={record} canUpdate={canUpdate} drafts={drafts} />;
  }
  if (section === "head") {
    return <HeadTemplateForm siteId={siteId} record={record} canUpdate={canUpdate} drafts={drafts} />;
  }
  return <RobotsTemplateForm record={record} canUpdate={canUpdate} drafts={drafts} />;
}

function HeadTemplateForm({
  siteId,
  record,
  canUpdate,
  drafts,
}: {
  siteId: string;
  record: CmsSeoSite;
  canUpdate: boolean;
  drafts: { current: SeoSiteDrafts };
}) {
  const { pagination, ...head } = record.content;
  const serverText = stringifySeoContent(head);
  const serverTextRef = useRef(serverText);
  serverTextRef.current = serverText;
  const defaultValues = useMemo<HeadValues>(
    () => ({ contentText: drafts.current.head ?? serverText }),
    [drafts, serverText],
  );
  const fields = useMemo<FormFieldSchema<HeadValues>[]>(
    () => [
      {
        name: "contentText",
        label: seoRecipeEditorLabel,
        type: "code",
        required: true,
        disabled: !canUpdate,
        description: seoRecipeEditorDescription,
        props: { ...codeProps, language: "json", height: seoSheetEditorMinHeight, minHeight: seoSheetEditorMinHeight },
      },
    ],
    [canUpdate],
  );
  const mutation = useSaveSeoSite(record, () => {
    drafts.current.head = undefined;
  });

  return (
    <AppForm<HeadValues>
      key={`seo-site-head-${record.revision}`}
      schema={headSchema}
      defaultValues={defaultValues}
      fields={fields}
      actions={formActions<HeadValues>(canUpdate, ({ form }) => {
        drafts.current.head = undefined;
        form.reset({ contentText: serverTextRef.current });
      })}
      disabled={mutation.isPending}
      layout={{ columns: 1, maxWidth: "xl", align: "center" }}
      renderFieldActionBefore={(fieldSchema) =>
        "name" in fieldSchema && fieldSchema.name === "contentText" ? (
          <SiteTemplateJsonActions
            disabled={mutation.isPending || !canUpdate}
            siteId={siteId}
            fieldName="contentText"
          />
        ) : null
      }
      onValuesChange={(values) => {
        drafts.current.head = values.contentText === serverTextRef.current ? undefined : values.contentText;
      }}
      onSubmit={(values) => {
        const changed = values.contentText !== serverTextRef.current;
        return mutation.mutateAsync({
          changed,
          content: changed ? { ...parseSeoContent(values.contentText), pagination } : record.content,
          robotsTxt: record.robotsTxt,
        });
      }}
      onSubmitError={(error) => mapSectionSubmitError(error, "contentText")}
    />
  );
}

const pageNumber = z.string().regex(/\{\{\s*pagination\.number\s*\}\}/, msg("Include {{ pagination.number }} in this field."));
const paginationSchema = z.object({ urlFormat: z.enum(["query", "path"]), title: pageNumber, description: pageNumber });

function PaginationForm({ record, canUpdate, drafts }: {
  record: CmsSeoSite;
  canUpdate: boolean;
  drafts: { current: SeoSiteDrafts };
}) {
  const control = useRef<TranslationControlHandle>(null);
  const copy = record.content.pagination;
  const saved: PaginationValues = {
    urlFormat: copy && typeof copy === "object" && "urlFormat" in copy && copy.urlFormat === "path" ? "path" : "query",
    title: copy && typeof copy === "object" && "title" in copy && typeof copy.title === "string" ? copy.title : "",
    description: copy && typeof copy === "object" && "description" in copy && typeof copy.description === "string" ? copy.description : "",
  };
  const mutation = useSaveSeoSite(record, () => {
    drafts.current.pagination = undefined;
    control.current?.reload();
  });
  return (
    <AppForm<PaginationValues>
      key={record.revision}
      schema={paginationSchema}
      defaultValues={drafts.current.pagination ?? saved}
      fields={[
        { name: "urlFormat", type: "select", required: true, props: { clearable: false }, label: msg("Pagination URL format"), disabled: !canUpdate,
          options: [{ label: "/blog?page=2", value: "query" }, { label: "/blog/page/2", value: "path" }] },
        { name: "title", type: "textarea", props: { rows: 2 }, label: msg("Pagination title"), required: true, disabled: !canUpdate,
          description: msg("Use {{ pagination.number }} for the page number and {{ pagination.heading }} for the section title.") },
        { name: "description", type: "textarea", label: msg("Pagination description"), required: true, disabled: !canUpdate,
          description: msg("Include {{ pagination.number }}. Use {{ pagination.firstItemTitle }} for the first item on this page.") },
      ]}
      layout={{ columns: 1, maxWidth: "xl", align: "center" }}
      actions={[
        { key: "translations", label: "Translations", content: <TranslationControl ref={control} translationKey="cms.seo.pagination" size="icon" /> },
        ...formActions<PaginationValues>(canUpdate, ({ form }) => {
          drafts.current.pagination = undefined;
          form.reset(saved);
        }),
      ]}
      disabled={mutation.isPending}
      onValuesChange={values => {
        drafts.current.pagination = values.urlFormat === saved.urlFormat && values.title === saved.title && values.description === saved.description ? undefined : values;
      }}
      onSubmit={values => mutation.mutateAsync({
        changed: values.urlFormat !== saved.urlFormat || values.title !== saved.title || values.description !== saved.description,
        robotsTxt: record.robotsTxt,
        content: { ...record.content, pagination: values },
      })}
    />
  );
}

function RobotsTemplateForm({
  record,
  canUpdate,
  drafts,
}: {
  record: CmsSeoSite;
  canUpdate: boolean;
  drafts: { current: SeoSiteDrafts };
}) {
  const serverTextRef = useRef(record.robotsTxt);
  serverTextRef.current = record.robotsTxt;
  const defaultValues = useMemo<RobotsValues>(
    () => ({ robotsTxt: drafts.current.robots ?? record.robotsTxt }),
    [drafts, record.robotsTxt],
  );
  const fields = useMemo<FormFieldSchema<RobotsValues>[]>(
    () => [
      {
        name: "robotsTxt",
        label: "robots.txt",
        type: "code",
        required: true,
        disabled: !canUpdate,
        description: msg("Used for /robots.txt when this site has no robots file."),
        props: { ...codeProps, language: "plaintext", minHeight: seoSheetEditorMinHeight },
      },
    ],
    [canUpdate],
  );
  const mutation = useSaveSeoSite(record, () => {
    drafts.current.robots = undefined;
  });

  return (
    <AppForm<RobotsValues>
      key={`seo-site-robots-${record.revision}`}
      schema={robotsSchema}
      defaultValues={defaultValues}
      fields={fields}
      actions={formActions<RobotsValues>(canUpdate, ({ form }) => {
        drafts.current.robots = undefined;
        form.reset({ robotsTxt: serverTextRef.current });
      })}
      disabled={mutation.isPending}
      layout={{ columns: 1, maxWidth: "xl", align: "center" }}
      onValuesChange={(values) => {
        drafts.current.robots = values.robotsTxt === serverTextRef.current ? undefined : values.robotsTxt;
      }}
      onSubmit={(values) => {
        const robotsTxt = normalizedRobotsTxt(values.robotsTxt);
        return mutation.mutateAsync({
          changed: robotsTxt !== record.robotsTxt,
          content: record.content,
          robotsTxt,
        });
      }}
      onSubmitError={(error) => mapSectionSubmitError(error, "robotsTxt")}
    />
  );
}

function mapSectionSubmitError<TPath extends "contentText" | "robotsTxt">(error: unknown, field: TPath) {
  const issues = readValidationErrorIssues(error);
  if (!issues.length) return undefined;
  return issues.map((issue) => {
    const contentIssue = issue.path === "content" || issue.path.startsWith("content.");
    const robotsIssue = issue.path === "robotsTxt";
    const matches = field === "contentText" ? contentIssue : robotsIssue;
    return {
      path: (matches ? field : "root") as TPath | "root",
      type: issue.code,
      message: issue.message,
    };
  });
}
