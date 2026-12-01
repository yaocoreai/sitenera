import { useMemo } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { z } from 'zod';
import { cmsRedirectStatusCodeNames } from '../../contract/redirect-status.ts';

import { HttpError } from '@admin/api/http/error';
import { AppForm } from '@admin/common/form/form';
import type { AppFormAction, FormFieldSchema } from '@admin/common/form/types';
import { SheetView } from '@admin/common/ui/sheet-view';
import {
  buildRedirectFormValues,
  buildRedirectMutationPayload,
  createEmptyRedirectFormValues,
  normalizeRedirectPath,
  redirectPathError,
  REDIRECT_ALL_SCOPE_VALUE,
  REDIRECT_FROM_PATH_MAX_LENGTH,
  REDIRECT_TO_PATH_MAX_LENGTH,
  toErrorMessage,
  type RedirectFormValues,
  type RedirectRow,
  type RedirectSiteRow,
} from '../lib/redirect';
import { cmsRedirectApi } from "@admin/api/modules/cms-redirect";
import { t } from '@admin/common/i18n';
import { msg } from "@admin/common/i18n";


function redirectFormSchema(retained?: { fromPath: string; toPath: string }) {
  return z.object({
  host: z.string(),
  fromPath: z.string().trim().min(1, msg('Enter a source path')).superRefine((value, context) => {
    const message = redirectPathError(value, REDIRECT_FROM_PATH_MAX_LENGTH, msg('Source path must be 686 characters or fewer'), retained?.fromPath);
    if (message) context.addIssue({ code: 'custom', message });
  }),
  toPath: z.string().trim().min(1, msg('Enter a target path')).superRefine((value, context) => {
    const message = redirectPathError(value, REDIRECT_TO_PATH_MAX_LENGTH, msg('Target path must be 2048 characters or fewer'), retained?.toPath);
    if (message) context.addIssue({ code: 'custom', message });
  }),
  statusCode: z.enum(cmsRedirectStatusCodeNames),
  remark: z.string().trim().max(500, msg('Remark must be 500 characters or fewer')),
});
}

const actions: AppFormAction<RedirectFormValues>[] = [
  { key: 'reset', label: msg('Reset'), type: 'reset', variant: 'outline' },
  { key: 'submit', label: msg('Save redirect'), type: 'submit', loadingLabel: 'Saving...' },
];

type RedirectSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: 'create' | 'edit';
  site: RedirectSiteRow;
  redirect?: RedirectRow;
  createVersion?: number;
};

export function RedirectSheet({
  open,
  onOpenChange,
  mode,
  site,
  redirect,
  createVersion = 0,
}: RedirectSheetProps) {
  const queryClient = useQueryClient();
  const initialValues = useMemo(
    () => mode === 'edit' && redirect ? buildRedirectFormValues(redirect) : createEmptyRedirectFormValues(),
    [mode, redirect],
  );
  const schema = useMemo(
    () => redirectFormSchema(mode === 'edit' && redirect ? { fromPath: redirect.fromPath, toPath: redirect.toPath } : undefined),
    [mode, redirect],
  );
  const fields = useMemo<FormFieldSchema<RedirectFormValues>[]>(() => {
    const hosts = site.domains.map((domain) => domain.host);
    if (redirect?.host && !hosts.includes(redirect.host)) hosts.push(redirect.host);

    return [
      {
        name: 'host',
        label: 'Domain scope',
        type: 'select',
        options: [
          { label: 'All domains', value: REDIRECT_ALL_SCOPE_VALUE },
          ...hosts.map((host) => ({ label: host, value: host })),
        ],
      },
      { name: 'fromPath', label: msg('Source path'), type: 'input', required: true, placeholder: '/aa-aa/dsfsd/fdsf', description: msg('Start with /, for example / or /aaa. Matched exactly. /ss, /ss-ss, and / are different paths, and a language prefix is not stripped.') },
      { name: 'toPath', label: msg('Target path'), type: 'input', required: true, placeholder: '/fsdfsf', description: msg('Start with /, for example / or /aaa. Written as stored. A language prefix is not added.') },
      {
        name: 'statusCode',
        label: 'HTTP status',
        type: 'select',
        options: [
          { label: '301 Permanent redirect', value: '301' },
          { label: '302 Temporary redirect', value: '302' },
        ],
      },
      { name: 'remark', label: 'Remark', type: 'textarea', placeholder: msg('Explain why this redirect exists.') },
    ];
  }, [redirect, site.domains]);
  const mutation = useMutation({
    mutationFn: async (values: RedirectFormValues) => {
      const payload = buildRedirectMutationPayload(values);
      return mode === 'create'
        ? cmsRedirectApi.create({ siteId: site.id, ...payload })
        : cmsRedirectApi.update({ redirectId: redirect!.id, ...payload, expectedRevision: redirect!.revision });
    },
    onSuccess: async () => {
      toast.success(mode === 'create' ? t("Redirect created") : t("Redirect updated"));
      await queryClient.invalidateQueries({ queryKey: ['cms', 'redirects', site.id] });
      onOpenChange(false);
    },
    onError: async (error) => {
      toast.error(toErrorMessage(error, msg('Failed to save redirect')));
      if (!(error instanceof HttpError) || (error.status !== 404 && error.status !== 409)) return;
      await queryClient.invalidateQueries({ queryKey: ['cms', 'redirects', site.id] });
      if (error.status === 404 || error.message.includes('revision conflict')) onOpenChange(false);
    },
  });

  return (
    <SheetView
      open={open}
      onOpenChange={onOpenChange}
      title={mode === 'create' ? t("Create redirect") : t("Edit redirect")}
      description={t("Redirect one public path to another. A domain-specific rule overrides the site-wide path.")}
    >
      <AppForm<RedirectFormValues>
        key={`${mode}-${redirect?.id ?? createVersion}-${redirect?.revision ?? 0}-${site.id}`}
        schema={schema}
        defaultValues={initialValues}
        fields={fields}
        actions={actions}
        disabled={mutation.isPending}
        layout={{ columns: 1, maxWidth: 'sm', align: 'center' }}
        onValidate={({ values }) => {
          const fromPath = normalizeRedirectPath(values.fromPath);
          const toPath = normalizeRedirectPath(values.toPath);
          const retained = mode === 'edit' && redirect ? redirect : undefined;
          const fromError = redirectPathError(values.fromPath, REDIRECT_FROM_PATH_MAX_LENGTH, msg('Source path must be 686 characters or fewer'), retained?.fromPath);
          if (fromError) return { path: 'fromPath', message: fromError };
          const toError = redirectPathError(values.toPath, REDIRECT_TO_PATH_MAX_LENGTH, msg('Target path must be 2048 characters or fewer'), retained?.toPath);
          if (toError) return { path: 'toPath', message: toError };
          return fromPath === toPath
            ? { path: 'toPath', message: msg('Target path must differ from source path') }
            : undefined;
        }}
        onSubmit={(values) => mutation.mutateAsync(values)}
      />
    </SheetView>
  );
}
