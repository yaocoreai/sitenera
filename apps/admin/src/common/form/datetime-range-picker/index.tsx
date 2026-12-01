import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';
import { format, parseISO } from 'date-fns';
import { CalendarIcon, X } from 'lucide-react';

import type { FormControlComponentProps, FormValueFieldSchema } from '@admin/common/form/types';
import {
  FormControl,
  FormField,
  FormFieldBody,
  FormFieldHeader,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { Button } from '@admin/common/ui/button';
import { Calendar } from '@admin/common/ui/calendar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@admin/common/ui/popover';
import { NestedIconAction } from '@admin/common/ui/nested-icon-action';
import { TimePicker } from '@admin/common/ui/time-picker';
import { cn } from '@admin/common/utils/style';
import { getBooleanProp } from '@admin/common/form/form-control-utils';
import { t, useUiText } from "@admin/common/i18n";
import { pickerClockWithPrecision, readPickerDateTime } from "../datetime-picker/value";


export default function FormDateTimeRangePickerControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const uiText = useUiText();
  const { control } = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const useSeconds = getBooleanProp(fieldSchema.props, 'useSeconds') ?? false;
  const defaultStartTime = useSeconds ? '00:00:00' : '00:00';
  const defaultEndTime = useSeconds ? '23:59:59' : '23:59';

  return (
    <FormField
      control={control}
      name={boundFieldSchema.name}
      render={({ field }) => {
        const value = Array.isArray(field.value) ? field.value : ['', ''];
        const startValue = value[0] || '';
        const endValue = value[1] || '';

        const readEndpoint = (value: unknown) => {
          const stored = readPickerDateTime(value);
          return stored ? { ...stored, time: pickerClockWithPrecision(stored.time, useSeconds) } : undefined;
        };
        const start = readEndpoint(startValue);
        const end = readEndpoint(endValue);
        const startDate = start ? parseISO(start.day) : undefined;
        const endDate = end ? parseISO(end.day) : undefined;
        const updateEndpoint = (stored: typeof start, fallbackTime: string, date?: Date, time?: string) => {
          const day = date ? format(date, 'yyyy-MM-dd') : stored?.day ?? format(new Date(), 'yyyy-MM-dd');
          return `${day} ${time || stored?.time || fallbackTime}`;
        };
        const handleStartChange = (date?: Date, time?: string) => {
          field.onChange([updateEndpoint(start, defaultStartTime, date, time), endValue]);
        };
        const handleEndChange = (date?: Date, time?: string) => {
          field.onChange([startValue, updateEndpoint(end, defaultEndTime, date, time)]);
        };
        const startLabel = start ? `${start.day} ${start.time}` : '…';
        const endLabel = end ? `${end.day} ${end.time}` : '…';
        const summary = start || end ? `${startLabel} – ${endLabel}` : null;

        return (
          <FormItem className='flex flex-col'>
            <FormFieldHeader
              label={fieldSchema.label}
              required={fieldSchema.required}
              description={fieldSchema.description}
            />
            <FormFieldBody>
              <Popover>
                <PopoverTrigger asChild>
                  <FormControl>
                    <Button
                      type='button'
                      variant='outline'
                      disabled={disabled}
                      className={cn(
                        'w-full pl-3 text-left font-normal',
                        !summary && 'text-muted-foreground'
                      )}
                    >
                      {summary ? (
                        <span className="flex-1 truncate text-left">{summary}</span>
                      ) : (
                        <span className="flex-1 truncate text-left">
                          {fieldSchema.placeholder ? t(fieldSchema.placeholder) : t("Select a datetime range")}
                        </span>
                      )}
                      <div className="ml-2 flex shrink-0 items-center">
                        {startValue || endValue ? (
                          <NestedIconAction
                            label={t("Clear {label}", { label: uiText(fieldSchema.label ?? "") })}
                            disabled={disabled}
                            className="mr-2"
                            onAction={() => field.onChange(['', ''])}
                          >
                            <X className="size-4 text-muted-foreground hover:text-foreground" />
                          </NestedIconAction>
                        ) : null}
                        <CalendarIcon className="h-4 w-4 opacity-50" />
                      </div>
                    </Button>
                  </FormControl>
                </PopoverTrigger>
                <PopoverContent className='w-auto p-3' align='start'>
                  <div className='flex flex-col gap-4 sm:flex-row'>
                    <div className='space-y-2'>
                      <Calendar
                        mode='single'
                        selected={startDate}
                        defaultMonth={startDate}
                        onSelect={(d) => d && handleStartChange(d)}
                        disabled={disabled}
                      />
                      <TimePicker
                        value={start?.time ?? ''}
                        onChange={(time) => handleStartChange(undefined, time)}
                        disabled={disabled}
                        useSeconds={useSeconds}
                        placeholder={t("Start time")}
                        clearable={false}
                      />
                    </div>
                    <div className='space-y-2'>
                      <Calendar
                        mode='single'
                        selected={endDate}
                        defaultMonth={endDate}
                        onSelect={(d) => d && handleEndChange(d)}
                        disabled={disabled}
                      />
                      <TimePicker
                        value={end?.time ?? ''}
                        onChange={(time) => handleEndChange(undefined, time)}
                        disabled={disabled}
                        useSeconds={useSeconds}
                        placeholder={t("End time")}
                        clearable={false}
                      />
                    </div>
                  </div>
                </PopoverContent>
              </Popover>
              <FormMessage />
            </FormFieldBody>
          </FormItem>
        );
      }}
    />
  );
}
