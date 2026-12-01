import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';

import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import {
  Field,
  FieldContent,
  FieldDescription as OptionDescription,
  FieldLabel as OptionLabel,
} from '@admin/common/ui/field';
import {
  FormControl,
  FormField,
  FormFieldBody,
  FormFieldHeader,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { RadioGroup, RadioGroupItem } from '@admin/common/ui/radio-group';
import { t } from '@admin/common/i18n';
import { cn } from '@admin/common/utils/style';

export default function FormRadioControl<TValues extends FieldValues>({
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
        <FormItem>
          <FormFieldHeader
            label={fieldSchema.label}
            required={fieldSchema.required}
            description={fieldSchema.description}
          />
          <FormFieldBody>
            <FormControl>
              <RadioGroup
              value={typeof field.value === 'string' ? field.value : ''}
              onValueChange={field.onChange}
              onBlur={field.onBlur}
              disabled={disabled}
              className='gap-3'
            >
              {(fieldSchema.options ?? []).map((option) => {
                const optionId = `${String(boundFieldSchema.name)}-${option.value}`;

                return (
                  <Field
                    key={option.value}
                    orientation='horizontal'
                    className={cn('gap-3 py-1', option.disabled && 'opacity-60')}
                  >
                    <RadioGroupItem
                      id={optionId}
                      value={option.value}
                      disabled={option.disabled}
                    />
                    {option.description ? (
                      <FieldContent>
                        <OptionLabel htmlFor={optionId} className='cursor-pointer font-normal'>
                          {t(option.label)}
                        </OptionLabel>
                        <OptionDescription>{t(option.description)}</OptionDescription>
                      </FieldContent>
                    ) : (
                      <OptionLabel htmlFor={optionId} className='cursor-pointer font-normal flex-auto'>
                        {t(option.label)}
                      </OptionLabel>
                    )}
                  </Field>
                );
              })}
              </RadioGroup>
            </FormControl>
            <FormMessage />
          </FormFieldBody>
        </FormItem>
      )}
    />
  );
}
