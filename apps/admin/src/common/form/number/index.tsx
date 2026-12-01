import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';

import { getNumberProp, getStringProp } from '@admin/common/form/form-control-utils';
import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import { t } from '@admin/common/i18n';
import {
  FormControl,
  FormFieldBody,
  FormFieldHeader,
  FormFieldScope,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { Input } from '@admin/common/ui/input';

function readNumberInput(value: unknown) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export default function FormNumberControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { register } = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;

  const min = getNumberProp(fieldSchema.props, 'min');
  const max = getNumberProp(fieldSchema.props, 'max');
  const step = getNumberProp(fieldSchema.props, 'step');
  const unit = getStringProp(fieldSchema.props, 'unit');
  const field = register(boundFieldSchema.name, { setValueAs: readNumberInput });

  return (
    <FormFieldScope name={boundFieldSchema.name}>
      <FormItem>
        <FormFieldHeader
          label={fieldSchema.label}
          required={fieldSchema.required}
          description={fieldSchema.description}
        />
        <FormFieldBody>
          <div className='relative flex items-center'>
            <FormControl>
              <Input
                {...field}
                type='number'
                min={min}
                max={max}
                step={step}
                disabled={disabled}
                placeholder={fieldSchema.placeholder ? t(fieldSchema.placeholder) : undefined}
                className={unit ? 'pr-12' : ''}
              />
            </FormControl>
            {unit ? (
              <span className='absolute right-3 text-sm text-muted-foreground pointer-events-none'>
                {t(unit)}
              </span>
            ) : null}
          </div>
          <FormMessage />
        </FormFieldBody>
      </FormItem>
    </FormFieldScope>
  );
}
