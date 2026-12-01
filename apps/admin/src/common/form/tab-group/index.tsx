import type { FieldValues } from 'react-hook-form';

import { getBooleanProp, getStringProp } from '@admin/common/form/form-control-utils';
import { useFormGroupContext } from '@admin/common/form/form-group-context';
import type { FormControlComponentProps, FormGroupControllerFieldSchema } from '@admin/common/form/types';
import {
  FormControl,
  FormDescription,
  FormItem,
  FormLabel,
} from '@admin/common/ui/form';
import { Tabs, TabsList, TabsTrigger } from '@admin/common/ui/tabs';
import { t } from '@admin/common/i18n';
import { cn } from '@admin/common/utils/style';

export default function FormTabGroupControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { activeGroup, setActiveGroup } = useFormGroupContext();
  const boundFieldSchema = fieldSchema as FormGroupControllerFieldSchema<TValues>;
  const orientation =
    getStringProp(boundFieldSchema.props, 'orientation') === 'vertical' ? 'vertical' : 'horizontal';
  const variant = getStringProp(boundFieldSchema.props, 'variant') === 'line' ? 'line' : 'default';
  const fullWidth = getBooleanProp(boundFieldSchema.props, 'fullWidth') ?? false;
  const justify = getStringProp(boundFieldSchema.props, 'justify') ?? 'center';
  const options = boundFieldSchema.options ?? [];
  const stretch = fullWidth && orientation === 'horizontal' && options.length > 0;

  const currentValue =
    activeGroup ?? boundFieldSchema.defaultValue ?? options[0]?.value ?? '';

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
        <Tabs
          value={currentValue}
          onValueChange={setActiveGroup}
          orientation={orientation}
          className={cn(
            'min-w-0 max-w-full',
            // AppForm fields use a 1.25rem gap. 0.25rem more totals the 1.5rem under a sheet tab bar.
            stretch ? 'mb-1 w-full' : 'mb-2',
            !stretch && (fullWidth ? 'w-full' : 'w-fit'),
            !fullWidth && justify === 'center' && 'mx-auto',
            !fullWidth && justify === 'end' && 'ml-auto',
          )}
        >
          <TabsList
            variant={variant}
            className={cn(
              stretch ? 'grid w-full' : fullWidth ? 'w-full' : 'w-fit',
              !stretch && justify === 'center' && 'justify-center',
              !stretch && justify === 'start' && 'justify-start',
              !stretch && justify === 'end' && 'justify-end',
              !stretch && orientation === 'horizontal' && 'h-auto max-w-full flex-wrap',
              orientation === 'vertical' && 'h-auto items-stretch',
            )}
            style={
              stretch
                ? { gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }
                : undefined
            }
          >
            {options.map((option) => (
              <TabsTrigger
                key={option.value}
                value={option.value}
                disabled={disabled || option.disabled}
                className={cn(
                  stretch ? 'w-full' : orientation === 'horizontal' && 'h-auto flex-none',
                )}
              >
                {t(option.label)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </FormControl>
    </FormItem>
  );
}
