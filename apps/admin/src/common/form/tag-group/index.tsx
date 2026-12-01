import type { FieldValues } from 'react-hook-form';

import { useFormGroupContext } from '@admin/common/form/form-group-context';
import type { FormControlComponentProps, FormGroupControllerFieldSchema } from '@admin/common/form/types';
import { t } from '@admin/common/i18n';
import { Badge } from '@admin/common/ui/badge';
import { FormDescription, FormItem, FormLabel } from '@admin/common/ui/form';
import { cn } from '@admin/common/utils/style';

export default function FormTagGroupControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { activeGroup, setActiveGroup } = useFormGroupContext();
  const boundFieldSchema = fieldSchema as FormGroupControllerFieldSchema<TValues>;
  const currentValue =
    activeGroup ?? boundFieldSchema.defaultValue ?? boundFieldSchema.options?.[0]?.value ?? '';

  return (
    <FormItem className='space-y-3'>
      {boundFieldSchema.label ? (
        <FormLabel>
          {t(boundFieldSchema.label)}
          {boundFieldSchema.required ? <span className='ml-1 text-destructive'>*</span> : null}
        </FormLabel>
      ) : null}
      {boundFieldSchema.description ? (
        <FormDescription>{t(boundFieldSchema.description)}</FormDescription>
      ) : null}
      <div className='flex flex-wrap justify-center gap-2 mb-2'>
        {(boundFieldSchema.options ?? []).map((option) => {
          const isActive = option.value === currentValue;

          return (
            <button
              key={option.value}
              type='button'
              disabled={disabled || option.disabled}
              className='rounded-full'
              onClick={() => setActiveGroup(option.value)}
            >
              <Badge
                variant={isActive ? 'default' : 'outline'}
                className={cn(
                  'cursor-pointer px-3 py-1 text-sm transition-colors',
                  disabled || option.disabled ? 'cursor-not-allowed opacity-50' : 'hover:border-primary/50',
                )}
              >
                {t(option.label)}
              </Badge>
            </button>
          );
        })}
      </div>
    </FormItem>
  );
}
