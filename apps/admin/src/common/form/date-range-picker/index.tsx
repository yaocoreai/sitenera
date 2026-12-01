import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';
import { format, parse } from 'date-fns';
import { CalendarIcon, X } from 'lucide-react';
import type { DateRange } from 'react-day-picker';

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
import { NestedIconAction } from '@admin/common/ui/nested-icon-action';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@admin/common/ui/popover';
import { cn } from '@admin/common/utils/style';
import { t, useUiText } from "@admin/common/i18n";


export default function FormDateRangePickerControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const uiText = useUiText();
  const { control } = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;

  return (
    <FormField
      control={control}
      name={boundFieldSchema.name}
      render={({ field }) => {
        const value = Array.isArray(field.value) ? field.value : ['', ''];
        const fromStr = value[0] || '';
        const toStr = value[1] || '';

        const from = fromStr ? parse(fromStr, 'yyyy-MM-dd', new Date()) : undefined;
        const to = toStr ? parse(toStr, 'yyyy-MM-dd', new Date()) : undefined;

        const dateRange: DateRange = { from, to };

        const handleSelect = (range: DateRange | undefined) => {
          if (!range) {
            field.onChange(['', '']);
            return;
          }
          const newFrom = range.from ? format(range.from, 'yyyy-MM-dd') : '';
          const newTo = range.to ? format(range.to, 'yyyy-MM-dd') : '';
          field.onChange([newFrom, newTo]);
        };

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
                      !from && !to && 'text-muted-foreground'
                    )}
                  >
                    {from || to ? (
                      <span className="flex-1 truncate text-left">
                        {`${from ? format(from, 'yyyy-MM-dd') : '…'} - ${to ? format(to, 'yyyy-MM-dd') : '…'}`}
                      </span>
                    ) : (
                      <span className="flex-1 truncate text-left">
                        {fieldSchema.placeholder ? t(fieldSchema.placeholder) : t("Select a date range")}
                      </span>
                    )}
                    <div className="ml-2 flex shrink-0 items-center">
                      {from || to ? (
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
              <PopoverContent className='w-auto p-0' align='start'>
                <Calendar
                  mode='range'
                  selected={dateRange}
                  defaultMonth={dateRange?.from ?? dateRange?.to}
                  onSelect={handleSelect}
                  disabled={disabled}
                  numberOfMonths={2}
                />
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
