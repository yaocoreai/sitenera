import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';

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
import { useUiText } from '@admin/common/i18n';
import { Input } from '@admin/common/ui/input';
import { Slider } from '@admin/common/ui/slider';
import { sliderDefaults } from './range';

export default function FormSliderControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const uiText = useUiText();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const min = getNumberProp(fieldSchema.props, 'min') ?? sliderDefaults.min;
  const max = getNumberProp(fieldSchema.props, 'max') ?? sliderDefaults.max;
  const step = getNumberProp(fieldSchema.props, 'step') ?? sliderDefaults.step;
  const showValue = getBooleanProp(fieldSchema.props, 'showValue') ?? true;
  const unit = getStringProp(fieldSchema.props, 'unit');
  const [storedValue, commit] = useStoredFieldValue(methods, boundFieldSchema.name);
  const numeric = typeof storedValue === 'number' ? storedValue : min;
  const slider = (
    <Slider
      className={showValue ? 'min-w-0 w-auto flex-1' : 'w-full'}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      label={fieldSchema.label ? uiText(fieldSchema.label) : undefined}
      value={[numeric]}
      onValueChange={(value) => commit(value[0] ?? min)}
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
                    max={max}
                    step={step}
                    disabled={disabled}
                    className={sliderValueInputClass}
                    value={typeof storedValue === 'number' ? storedValue : ''}
                    onChange={(event) => {
                      const val = event.target.value;
                      if (val === '') {
                        commit(undefined);
                        return;
                      }
                      const num = Number.parseFloat(val);
                      if (!Number.isNaN(num)) commit(num);
                    }}
                  />
                </FormControl>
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
