import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';

import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import { t } from '@admin/common/i18n';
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
import { Checkbox } from '@admin/common/ui/checkbox';
import { cn } from '@admin/common/utils/style';

function normalizeValues(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export default function FormCheckboxControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;

  return (
    <FormField
      control={control}
      name={boundFieldSchema.name}
      render={({ field }) => {
        const selectedValues = normalizeValues(field.value);
        const selectedValueSet = new Set(selectedValues);

        const updateValues = (value: string, checked: boolean) => {
          if (checked) {
            field.onChange(
              selectedValueSet.has(value) ? selectedValues : [...selectedValues, value],
            );
            return;
          }

          field.onChange(selectedValues.filter((item) => item !== value));
        };

        return (
          <FormItem>
            <FormFieldHeader
              label={fieldSchema.label}
              required={fieldSchema.required}
              description={fieldSchema.description}
            />
            <FormFieldBody>
              <FormControl>
                <div className='grid gap-3'>
                {(fieldSchema.options ?? []).map((option) => {
                  const optionId = `${String(boundFieldSchema.name)}-${option.value}`;
                  const optionDisabled = disabled || option.disabled;
                  const checked = selectedValueSet.has(option.value);

                  return (
                    <Field
                      key={option.value}
                      orientation='horizontal'
                      className={cn(
                        'gap-3 py-1',
                        optionDisabled && 'opacity-60',
                      )}
                    >
                      <Checkbox
                        id={optionId}
                        name={optionId}
                        checked={checked}
                        disabled={optionDisabled}
                        onBlur={field.onBlur}
                        onCheckedChange={(nextChecked) =>
                          updateValues(option.value, Boolean(nextChecked))
                        }
                      />
                      {option.description ? (
                        <FieldContent>
                          <OptionLabel htmlFor={optionId} className="cursor-pointer font-normal">
                            {t(option.label)}
                          </OptionLabel>
                          <OptionDescription>{t(option.description)}</OptionDescription>
                        </FieldContent>
                      ) : (
                        <OptionLabel htmlFor={optionId} className="cursor-pointer font-normal flex-auto">
                          {t(option.label)}
                        </OptionLabel>
                      )}
                    </Field>
                  );
                })}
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
