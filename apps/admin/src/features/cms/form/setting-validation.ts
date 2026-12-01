import { useRef } from 'react';
import type { FieldValues, Path, UseFormReturn } from 'react-hook-form';

import type { AppFormProps, AppFormValidateContext, AppFormValidationIssue } from '@admin/common/form/types';
import { matchesSettingChange, type SettingField } from '@admin/features/cms/theme/data/settings';
import { validateCmsSettingValues } from './validation';

export function useCmsSettingValidation<TValues extends FieldValues>(
  settingFields: readonly SettingField[] | undefined,
  onValidate?: AppFormProps<TValues>['onValidate'],
  onValuesChange?: AppFormProps<TValues>['onValuesChange'],
) {
  const errorPaths = useRef<Path<TValues>[]>([]);
  const validate = (values: TValues) =>
    settingFields?.length ? validateCmsSettingValues(settingFields, values as Record<string, unknown>) : [];
  return {
    onValidate: async (context: AppFormValidateContext<TValues>) => {
      const external = await onValidate?.(context);
      return [
        ...validate(context.values),
        ...(external ? (Array.isArray(external) ? external : [external]) : []),
      ] as AppFormValidationIssue<TValues>[];
    },
    onValuesChange(values: TValues, form: UseFormReturn<TValues>, info?: { name?: string }) {
      const changed = info?.name;
      const fields = settingFields ?? [];
      const targets = changed ? changedSettings(fields, changed) : fields;
      const scoped = Boolean(changed) && targets.length < fields.length;
      const issues = scoped ? validateCmsSettingValues(targets, values as Record<string, unknown>) : validate(values);
      if (issues.length === 0 && errorPaths.current.length === 0) {
        onValuesChange?.(values, form, info);
        return;
      }
      if (!scoped) {
        if (errorPaths.current.length) form.clearErrors(errorPaths.current);
        errorPaths.current = issues.flatMap((issue) =>
          issue.path && issue.path !== 'root' ? [issue.path as Path<TValues>] : [],
        );
        issues.forEach((issue) =>
          form.setError((issue.path ?? 'root') as Path<TValues>, {
            type: issue.type,
            message: issue.message,
          }),
        );
        onValuesChange?.(values, form, info);
        return;
      }
      const covers = (path: string) => targets.some((field) => path === field.id || path.startsWith(`${field.id}.`));
      const stale = errorPaths.current.filter((path) => covers(String(path)));
      if (stale.length) form.clearErrors(stale);
      const nextPaths = issues.flatMap((issue) =>
        issue.path && issue.path !== 'root' ? [issue.path as Path<TValues>] : [],
      );
      errorPaths.current = [...errorPaths.current.filter((path) => !covers(String(path))), ...nextPaths];
      issues.forEach((issue) =>
        form.setError((issue.path ?? 'root') as Path<TValues>, {
          type: issue.type,
          message: issue.message,
        }),
      );
      onValuesChange?.(values, form, info);
    },
  };
}

const singleTargets = new WeakMap<SettingField, readonly SettingField[]>();

function changedSettings(fields: readonly SettingField[], changedName: string) {
  let found: SettingField | undefined;
  for (const field of fields) {
    if (!matchesSettingChange(field.id, changedName)) continue;
    if (found) return fields.filter((item) => matchesSettingChange(item.id, changedName));
    found = field;
  }
  if (!found) return fields;
  let targets = singleTargets.get(found);
  if (!targets) {
    targets = [found];
    singleTargets.set(found, targets);
  }
  return targets;
}
