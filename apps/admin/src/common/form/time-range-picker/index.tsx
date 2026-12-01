import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';

import { getBooleanProp } from '@admin/common/form/form-control-utils';
import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import {
  FormControl,
  FormField,
  FormFieldBody,
  FormFieldHeader,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { TimePicker } from '@admin/common/ui/time-picker';
import { t } from "@admin/common/i18n";


export default function FormTimeRangePickerControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const useSeconds = getBooleanProp(fieldSchema.props, 'useSeconds') ?? false;

  return (
    <FormField
      control={control}
      name={boundFieldSchema.name}
      render={({ field }) => {
        const value = Array.isArray(field.value) ? field.value : ['', ''];
        const startTime = value[0] || '';
        const endTime = value[1] || '';

        const handleStartTimeChange = (newStartTime: string) => {
          field.onChange([newStartTime, endTime]);
        };

        const handleEndTimeChange = (newEndTime: string) => {
          field.onChange([startTime, newEndTime]);
        };

        return (
          <FormItem className='flex flex-col'>
            <FormFieldHeader
              label={fieldSchema.label}
              required={fieldSchema.required}
              description={fieldSchema.description}
            />
            <FormFieldBody>
              <FormControl>
                <div className='flex items-center gap-2'>
                <div className='flex-1'>
                  <TimePicker
                    value={startTime}
                    onChange={handleStartTimeChange}
                    disabled={disabled}
                    placeholder={t("Start time")}
                    useSeconds={useSeconds}
                    {...(fieldSchema.props || {})}
                  />
                </div>
                <span className='text-muted-foreground'>-</span>
                <div className='flex-1'>
                  <TimePicker
                    value={endTime}
                    onChange={handleEndTimeChange}
                    disabled={disabled}
                    placeholder={t("End time")}
                    useSeconds={useSeconds}
                    {...(fieldSchema.props || {})}
                  />
                </div>
                </div>
              </FormControl>
              <FormMessage />
            </FormFieldBody>
          </FormItem>
        );
      }}
    />
  );
}
