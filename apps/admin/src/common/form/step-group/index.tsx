import type { FieldValues } from 'react-hook-form';

import { useFormGroupContext } from '@admin/common/form/form-group-context';
import type { FormControlComponentProps, FormGroupControllerFieldSchema } from '@admin/common/form/types';
import {
  FormControl,
  FormDescription,
  FormItem,
  FormLabel,
} from '@admin/common/ui/form';
import { t } from '@admin/common/i18n';
import { cn } from '@admin/common/utils/style';

export default function FormStepGroupControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { activeGroup, setActiveGroup } = useFormGroupContext();
  const boundFieldSchema = fieldSchema as FormGroupControllerFieldSchema<TValues>;
  const options = boundFieldSchema.options ?? [];
  const currentValue =
    activeGroup ?? boundFieldSchema.defaultValue ?? options[0]?.value ?? '';
  const currentIndex = options.findIndex((option) => option.value === currentValue);

  return (
    <FormItem>
      {boundFieldSchema.label ? (
        <FormLabel>
          {t(boundFieldSchema.label)}
          {boundFieldSchema.required ? <span className='ml-1 text-destructive'>*</span> : null}
        </FormLabel>
      ) : null}
      {boundFieldSchema.description ? (
        <FormDescription>{boundFieldSchema.description}</FormDescription>
      ) : null}
      <FormControl>
        <div className='grid w-full py-2' style={{ gridTemplateColumns: `repeat(${Math.max(options.length, 1)}, minmax(0, 1fr))` }}>
          {options.map((option, index) => {
            const isActive = option.value === currentValue;
            const isCompleted = currentIndex > index;
            const isReached = currentIndex >= index;
            const isClickable =
              !disabled && !option.disabled && index < currentIndex;
            const description = t(option.description ?? option.label);

            return (
              <button
                key={option.value}
                type='button'
                disabled={!isClickable}
                onClick={() => setActiveGroup(option.value)}
                className={cn(
                  'group flex min-w-0 flex-col items-center gap-2 rounded-md outline-none transition-colors',
                  isClickable ? 'cursor-pointer' : 'cursor-not-allowed',
                  !isClickable && !isActive && !isCompleted && 'opacity-50',
                  'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                )}
              >
                <span className='flex w-full items-center'>
                  <span
                    className={cn(
                      'h-[2px] flex-1',
                      index === 0 ? 'bg-transparent' : isReached ? 'bg-primary' : 'bg-muted',
                    )}
                  />
                  <span
                    className={cn(
                      'flex size-8 shrink-0 items-center justify-center rounded-full border-2 text-sm font-semibold transition-colors',
                      isActive || isCompleted
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-muted bg-background text-muted-foreground group-hover:border-muted-foreground',
                    )}
                  >
                    {index + 1}
                  </span>
                  <span
                    className={cn(
                      'h-[2px] flex-1',
                      index === options.length - 1
                        ? 'bg-transparent'
                        : isCompleted
                          ? 'bg-primary'
                          : 'bg-muted',
                    )}
                  />
                </span>
                <span
                  className={cn(
                    'max-w-full px-1 text-center text-xs font-medium text-pretty transition-colors',
                    isActive || isCompleted ? 'text-foreground' : 'text-muted-foreground group-hover:text-foreground',
                  )}
                >
                  {description}
                </span>
              </button>
            );
          })}
        </div>
      </FormControl>
    </FormItem>
  );
}
