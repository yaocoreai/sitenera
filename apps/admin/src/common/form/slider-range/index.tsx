import type { FieldValues } from 'react-hook-form';
import { useFormContext, useFormState } from 'react-hook-form';

import { getBooleanProp, getNumberProp, getStringProp } from '@admin/common/form/form-control-utils';
import { useStoredFieldValue } from '@admin/common/form/form-value-subscription';
import { sliderValueInputClass, SliderValueUnit } from '@admin/common/form/slider-value';
import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import {
  FormControl,
  FormFieldBody,
  FormFieldHeader,
  FormFieldScope,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { t } from '@admin/common/i18n';
import { Input } from '@admin/common/ui/input';
import { Slider } from '@admin/common/ui/slider';

export default function FormSliderRangeControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const min = getNumberProp(fieldSchema.props, 'min') ?? 0;
  const max = getNumberProp(fieldSchema.props, 'max') ?? 100;
  const step = getNumberProp(fieldSchema.props, 'step') ?? 1;
  const showValue = getBooleanProp(fieldSchema.props, 'showValue') ?? true;
  const unit = getStringProp(fieldSchema.props, 'unit');
  const [storedValue, commit] = useStoredFieldValue(methods, boundFieldSchema.name);
  const currentValue = Array.isArray(storedValue) ? storedValue : [min, max];
  const valMin = typeof currentValue[0] === 'number' ? currentValue[0] : min;
  const valMax = typeof currentValue[1] === 'number' ? currentValue[1] : max;
  const formState = useFormState({ control: methods.control, name: boundFieldSchema.name });
  const invalid = methods.getFieldState(boundFieldSchema.name, formState).invalid;
  const slider = (
    <Slider
      className={showValue ? 'min-w-0 w-auto flex-1' : 'w-full'}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      value={[valMin, valMax]}
      onValueChange={(value) => commit([value[0] ?? min, value[1] ?? max])}
    />
  );

  return (
    <FormFieldScope name={boundFieldSchema.name}>
      <FormItem>
        <FormFieldHeader
          label={fieldSchema.label}
          required={fieldSchema.required}
          description={fieldSchema.description}
        />
        <FormFieldBody>
          <div className='flex min-w-0 items-center gap-3'>
            {showValue ? slider : <FormControl>{slider}</FormControl>}
            {showValue ? (
              <div className='flex shrink-0 items-center gap-1.5'>
                <FormControl>
                  <Input
                    type='number'
                    min={min}
                    max={valMax}
                    step={step}
                    disabled={disabled}
                    className={sliderValueInputClass}
                    value={valMin}
                    onChange={(event) => {
                      const val = event.target.value;
                      if (val === '') {
                        commit([min, valMax]);
                        return;
                      }
                      const num = Number.parseFloat(val);
                      if (!Number.isNaN(num)) commit([Math.min(num, valMax), valMax]);
                    }}
                  />
                </FormControl>
                <span className='text-muted-foreground'>-</span>
                <Input
                  type='number'
                  min={valMin}
                  max={max}
                  step={step}
                  disabled={disabled}
                  aria-invalid={invalid}
                  aria-label={t("Maximum")}
                  className={sliderValueInputClass}
                  value={valMax}
                  onChange={(event) => {
                    const val = event.target.value;
                    if (val === '') {
                      commit([valMin, max]);
                      return;
                    }
                    const num = Number.parseFloat(val);
                    if (!Number.isNaN(num)) commit([valMin, Math.max(num, valMin)]);
                  }}
                />
                {unit ? <SliderValueUnit unit={unit} /> : null}
              </div>
            ) : null}
          </div>
          <FormMessage />
        </FormFieldBody>
      </FormItem>
    </FormFieldScope>
  );
}
