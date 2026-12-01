import { RotateCcw, Search } from 'lucide-react';
import { useLayoutEffect, type RefObject } from "react";
import type { DefaultValues, FieldValues, UseFormReturn } from 'react-hook-form';

import type { AppDataFilterFormProps } from '@admin/common/data/types';
import { AppForm } from '@admin/common/form/form';
import type { AppFormAction, AppFormProps } from '@admin/common/form/types';
import { Card, CardContent } from '@admin/common/ui/card';
import { cn } from '@admin/common/utils/style';
import { dataFilterActionLabels } from "./data-filter-agent";

export function AppDataFilterForm<TValues extends FieldValues>({
  schema,
  defaultValues,
  query,
  fields,
  controls,
  layout,
  actions,
  submitLabel,
  resetLabel,
  className,
  formClassName,
  fieldsClassName,
  actionsClassName,
  onSubmit,
  onReset,
  onValuesChange,
  disabled = false,
  draftRef,
  panelRef,
}: AppDataFilterFormProps<TValues> & {
  draftRef?: RefObject<UseFormReturn<TValues> | null>;
  panelRef?: RefObject<HTMLDivElement | null>;
}) {
  useLayoutEffect(() => () => {
    if (draftRef) draftRef.current = null;
  }, [draftRef]);
  const labels = dataFilterActionLabels(submitLabel, resetLabel);
  const resolvedActions: AppFormAction<TValues>[] =
    actions ??
    [
      {
        key: 'reset',
        label: labels.resetLabel,
        type: 'reset',
        variant: 'outline',
        size: 'sm',
        icon: <RotateCcw className='size-4' />,
      },
      {
        key: 'submit',
        label: labels.submitLabel,
        type: 'submit',
        size: 'sm',
        icon: <Search className='size-4' />,
      },
    ];

  const formProps: AppFormProps<TValues> = {
    schema,
    defaultValues: query ? query.values as DefaultValues<TValues> : defaultValues,
    fields,
    controls,
    layout: {
      ...layout,
      fillRow: true,
    },
    actions: resolvedActions,
    className: cn('max-w-none', formClassName),
    fieldsClassName,
    actionsClassName,
    onSubmit: query ? (values, event) => {
      query.setValues(values);
      return onSubmit?.(values, event);
    } : onSubmit,
    onReset: query ? (values, form) => {
      query.reset();
      onReset?.(values, form);
    } : onReset,
    onValuesChange: draftRef ? (values, form) => {
      draftRef.current = form;
      onValuesChange?.(values, form);
    } : onValuesChange,
    disabled,
  };

  return (
    <Card ref={panelRef} className={cn('rounded-md bg-muted/10', className)}>
      <CardContent>
        <AppForm {...formProps} />
      </CardContent>
    </Card>
  );
}
