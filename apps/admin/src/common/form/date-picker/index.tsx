import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';
import { format } from 'date-fns';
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
import { NestedIconAction } from '@admin/common/ui/nested-icon-action';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@admin/common/ui/popover';
import { cn } from '@admin/common/utils/style';
import { t, useUiText } from "@admin/common/i18n";


export default function FormDatePickerControl<TValues extends FieldValues>({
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
        const fieldValue = field.value;
        const selectedDate =
          typeof fieldValue === 'string' && fieldValue
            ? new Date(`${fieldValue}T00:00:00`)
            : undefined;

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
                        !selectedDate && 'text-muted-foreground'
                      )}
                    >
                      {selectedDate ? (
                        <span className="flex-1 truncate text-left">
                          {format(selectedDate, 'yyyy-MM-dd')}
                        </span>
                      ) : (
                        <span className="flex-1 truncate text-left">
                          {fieldSchema.placeholder ? t(fieldSchema.placeholder) : t("Select a date")}
                        </span>
                      )}
                      <div className="ml-2 flex shrink-0 items-center">
                        {selectedDate ? (
                          <NestedIconAction
                            label={t("Clear {label}", { label: uiText(fieldSchema.label ?? "") })}
                            disabled={disabled}
                            className="mr-2"
                            onAction={() => field.onChange('')}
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
                    mode='single'
                    selected={selectedDate}
                    defaultMonth={selectedDate}
                    onSelect={(date) => {
                      field.onChange(date ? format(date, 'yyyy-MM-dd') : '');
                    }}
                    disabled={disabled}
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
