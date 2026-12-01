import { AppForm } from "@admin/common/form/form";
import { useMemo } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { z } from 'zod';

import type { AppFormAction, FormFieldOption, FormFieldSchema } from '@admin/common/form/types';
import { invalidateResolveCache } from '@admin/common/query/resolve-cached';
import { SheetView } from '@admin/common/ui/sheet-view';
import {
  buildSiteFileFormValues,
  buildSiteFilePayload,
  siteFileAssetKind,
  siteFileAssetReference,
  siteFileContentOptions,
  siteFileFormIssues,
  siteFilePathError,
  SITE_FILE_SITE_WIDE_SCOPE,
  cmsSiteFileContentKinds,
  siteFileMediaTypes,
  type SiteFileFormValues,
  type SiteFileRow,
  type SiteRow,
  toErrorMessage,
} from '../lib/site-file';
import { cmsApi } from "@admin/api/modules/cms";
import { t } from '@admin/common/i18n';
import { msg } from "@admin/common/i18n";


const siteFileCodeLanguages = ['plaintext', 'html', 'css', 'javascript', 'typescript', 'json', 'markdown'] as const;

type SiteFileCodeLanguage = (typeof siteFileCodeLanguages)[number];

const siteFileExtensionLanguages = {
  html: 'html',
  htm: 'html',
  css: 'css',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  json: 'json',
  webmanifest: 'json',
  md: 'markdown',
  markdown: 'markdown',
} as const satisfies Record<string, Exclude<SiteFileCodeLanguage, 'plaintext'>>;

type SiteFileEditorFormValues = Omit<SiteFileFormValues, 'text'> & {
  text: { language: string; content: string };
};

export function inferCodeLanguage(path: string): SiteFileCodeLanguage {
  const extension = path.toLowerCase().split('.').pop() ?? '';
  return Object.hasOwn(siteFileExtensionLanguages, extension)
    ? siteFileExtensionLanguages[extension as keyof typeof siteFileExtensionLanguages]
    : 'plaintext';
}

const siteFileFormSchema = z.object({
  domainId: z.string(),
  path: z.string().trim().min(1, msg('Enter a path')).superRefine((value, context) => {
    const message = siteFilePathError(value);
    if (message) context.addIssue({ code: 'custom', message });
  }),
  contentType: z.enum(cmsSiteFileContentKinds),
  mediaType: z.string().trim().max(255),
  text: z.object({
    language: z.string(),
    content: z.string().max(200_000),
  }),
  file: z.object({
    reference: z.literal(siteFileAssetReference),
    id: z.string().uuid(),
  }).nullable(),
  url: z.string(),
}).superRefine((values, context) => {
  for (const issue of siteFileFormIssues(values)) {
    context.addIssue({ code: 'custom', path: [issue.path], message: issue.message });
  }
});

const actions: AppFormAction<SiteFileEditorFormValues>[] = [
  { key: 'reset', label: msg('Reset'), type: 'reset', variant: 'outline' },
  { key: 'submit', label: 'Save', type: 'submit', loadingLabel: 'Saving...' },
];

type SiteFileSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  site: SiteRow;
  file?: SiteFileRow;
  createVersion?: number;
};

export function SiteFileSheet({ open, onOpenChange, site, file, createVersion = 0 }: SiteFileSheetProps) {
  const queryClient = useQueryClient();
  const domainOptions = useMemo<FormFieldOption[]>(() => [
    { label: 'All site domains', value: SITE_FILE_SITE_WIDE_SCOPE },
    ...site.domains.map((domain) => ({ label: domain.host, value: domain.id })),
  ], [site.domains]);
  const mediaTypeOptions = useMemo<FormFieldOption[]>(() => {
    const current = typeof file?.contentType === 'string' ? file.contentType : '';
    const values = current && !(siteFileMediaTypes as readonly string[]).includes(current)
      ? [current, ...siteFileMediaTypes]
      : [...siteFileMediaTypes];
    return values.map((value) => ({ label: value, value }));
  }, [file?.contentType]);
  const fields = useMemo<FormFieldSchema<SiteFileEditorFormValues>[]>(() => [
    { name: 'domainId', label: 'Domain scope', type: 'select', options: domainOptions, description: msg('Site-wide files apply when no domain-specific path overrides them.') },
    { name: 'path', label: msg('Public path'), type: 'input', required: true, placeholder: '/aa-aa/dsfsd/fdsf', description: msg('Start with /, for example / or /aaa. Matched exactly. /ss, /ss-ss, and / are different paths, and a language prefix is not stripped.') },
    { name: 'mediaType', label: 'Content type', type: 'select', required: true, options: mediaTypeOptions, visibleWhen: { field: 'contentType', operator: 'notEquals', value: 'url' } },
    {
      name: 'contentType', label: msg('Content'), type: 'select', required: true,
      options: siteFileContentOptions,
    },
    { name: 'text', label: msg('Text content'), type: 'code', props: { structured: true, languages: siteFileCodeLanguages, minHeight: 360, wordWrap: true }, visibleWhen: { field: 'contentType', operator: 'equals', value: 'text' } },
    {
      name: 'file',
      label: msg('Asset file'),
      type: 'cms-asset',
      required: true,
      description: msg('Select any file from this site Asset library.'),
      props: { resourceType: siteFileAssetKind },
      visibleWhen: { field: 'contentType', operator: 'equals', value: 'asset' },
    },
    { name: 'url', label: msg('External URL'), type: 'input', required: true, placeholder: 'https://cdn.example.com/file.pdf', visibleWhen: { field: 'contentType', operator: 'equals', value: 'url' } },
  ], [domainOptions, mediaTypeOptions]);
  const initialValues = useMemo<SiteFileEditorFormValues>(() => {
    const values = buildSiteFileFormValues(file);
    return {
      ...values,
      text: { language: inferCodeLanguage(values.path), content: values.text },
    };
  }, [file]);
  const mutation = useMutation({
    mutationFn: async (values: SiteFileEditorFormValues) => {
      const payload = buildSiteFilePayload({ ...values, text: values.text.content });
      return file
        ? cmsApi.file.update({ siteFileId: file.id,
            ...payload,
            domainId: values.domainId === SITE_FILE_SITE_WIDE_SCOPE ? null : values.domainId,
            expectedRevision: file.revision,
          })
        : cmsApi.file.create({ siteId: site.id, ...payload });
    },
    onSuccess: async () => {
      toast.success(file ? t("Site file updated") : t("Site file created"));
      await queryClient.invalidateQueries({ queryKey: ['cms', 'files', site.id] });
      await invalidateResolveCache(queryClient, ['cms-file']);
      onOpenChange(false);
    },
    onError: (error) => toast.error(toErrorMessage(error, msg('Failed to save site file'))),
  });

  return (
    <SheetView
      open={open}
      onOpenChange={onOpenChange}
      title={file ? t("Edit site file") : t("Create site file")}
      description={t("Configure a public file for {site}.", { site: site.remark || site.id })}
    >
      <AppForm<SiteFileEditorFormValues>
        key={`${file?.id ?? `create-${createVersion}`}-${file?.revision ?? 0}`}
        schema={siteFileFormSchema}
        defaultValues={initialValues}
        fields={fields}
        actions={actions}
        disabled={mutation.isPending}
        layout={{ columns: 1, maxWidth: 'sm', align: 'center' }}
        onSubmit={(values) => mutation.mutateAsync(values)}
      />
    </SheetView>
  );
}
