import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';

import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import { t } from '@admin/common/i18n';
import {
  FormControl,
  FormField,
  FormFieldBody,
  FormFieldHeader,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { TimePicker } from '@admin/common/ui/time-picker';

export default function FormTimePickerControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;

  return (
    <FormField
      control={control}
      name={boundFieldSchema.name}
      render={({ field }) => (
        <FormItem className='flex flex-col'>
          <FormFieldHeader
            label={fieldSchema.label}
            required={fieldSchema.required}
            description={fieldSchema.description}
          />
          <FormFieldBody>
            <FormControl>
              <TimePicker
                value={field.value}
                onChange={field.onChange}
                disabled={disabled}
                placeholder={fieldSchema.placeholder ? t(fieldSchema.placeholder) : undefined}
                {...(fieldSchema.props || {})}
              />
            </FormControl>
            <FormMessage />
          </FormFieldBody>
        </FormItem>
      )}
    />
  );
}
