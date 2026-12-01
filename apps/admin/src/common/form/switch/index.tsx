import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';

import { useFormSize } from '@admin/common/form/form-size';
import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import {
  FormControl,
  FormField,
  FormFieldBody,
  FormFieldHeader,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { Switch } from '@admin/common/ui/switch';

export default function FormSwitchControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const formSize = useFormSize();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;

  return (
    <FormField
      control={control}
      name={boundFieldSchema.name}
      render={({ field }) => (
        <FormItem>
          <FormFieldHeader
            label={fieldSchema.label}
            required={fieldSchema.required}
            description={fieldSchema.description}
          />
          <FormFieldBody>
            <div className='flex'>
              <FormControl>
                <Switch
                  checked={Boolean(field.value)}
                  onCheckedChange={(checked) => field.onChange(Boolean(checked))}
                  disabled={disabled}
                  size={formSize === 'sm' ? 'sm' : 'default'}
                />
              </FormControl>
            </div>
            <FormMessage />
          </FormFieldBody>
        </FormItem>
      )}
    />
  );
}
