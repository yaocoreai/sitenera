import { useState } from 'react';
import { useFormContext } from 'react-hook-form';
import type { FieldValues } from 'react-hook-form';

import { useFormValueChanges } from '@admin/common/form/form-value-subscription';
import type {
  AppFormAction,
  AppFormControlSize,
  FormActionContext,
  FormValidationResult,
} from '@admin/common/form/types';
import { msg, t } from '@admin/common/i18n';
import { Button } from '@admin/common/ui/button';
import { Spinner } from '@admin/common/ui/spinner';
import { cn } from '@admin/common/utils/style';

type FormActionsProps<TValues extends FieldValues> = {
  actions: AppFormAction<TValues>[];
  actionsLayout?: "row" | "stack";
  controlSize?: AppFormControlSize;
  disabled?: boolean;
  isSubmitting?: boolean;
  activeGroup?: string;
  setActiveGroup: (value: string) => void;
  submit: () => Promise<boolean>;
  validate: () => Promise<FormValidationResult<TValues>>;
  reset: () => void;
};

export function FormActions<TValues extends FieldValues>({
  actions,
  actionsLayout = 'row',
  controlSize = 'default',
  disabled = false,
  isSubmitting = false,
  activeGroup,
  setActiveGroup,
  submit,
  validate,
  reset,
}: FormActionsProps<TValues>) {
  const methods = useFormContext<TValues>();
  useFormValueChanges(methods, actions.some((action) => !action.content && typeof action.disabled === 'function'));
  const [pendingActionKey, setPendingActionKey] = useState<string | null>(null);

  function getActionContext(): FormActionContext<TValues> {
    return {
      values: methods.getValues(),
      form: methods,
      disabled,
      submitting: isSubmitting,
      activeGroup,
      setActiveGroup,
      validate,
      submit,
      reset,
    };
  }

  async function handleActionClick(action: AppFormAction<TValues>) {
    if (action.type === 'submit') {
      return;
    }

    if (action.type === 'reset') {
      reset();
    }

    if (!action.onClick) {
      return;
    }

    setPendingActionKey(action.key);

    try {
      await action.onClick(getActionContext());
    } finally {
      setPendingActionKey(null);
    }
  }

  const stacked = actionsLayout === 'stack';

  return (
    <div className={stacked ? 'flex w-full flex-col items-stretch gap-2' : 'flex flex-wrap items-center justify-center gap-3'}>
      {actions.map((action) => {
        if (action.content) return <div className={stacked ? 'w-full' : undefined} key={action.key}>{action.content}</div>;

        const isActionPending = pendingActionKey === action.key;
        const isLoading =
          (action.type === 'submit' && isSubmitting) ||
          (isActionPending && Boolean(action.loadingLabel));
        const isDisabled =
          typeof action.disabled === 'function'
            ? action.disabled(getActionContext())
            : action.disabled;
        const finalDisabled = disabled || isSubmitting || isActionPending || isDisabled;

        return (
          <Button
            key={action.key}
            data-form-action={action.key}
            type={action.type === 'submit' ? 'submit' : 'button'}
            variant={action.variant ?? (action.type === 'reset' ? 'outline' : 'default')}
            size={action.size ?? 'default'}
            className={cn(stacked && 'w-full', controlSize === 'sm' && 'h-9!', action.className)}
            disabled={finalDisabled}
            onClick={() => void handleActionClick(action)}
          >
            {isLoading ? <Spinner /> : action.icon}
            {isLoading
              ? t(action.loadingLabel ?? (action.type === 'submit' ? msg('Submitting...') : msg('Processing...')))
              : t(action.label)}
          </Button>
        );
      })}
    </div>
  );
}
