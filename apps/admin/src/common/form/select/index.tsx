import { useState } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';
import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';

import type { FormControlComponentProps, FormFieldOption, FormValueFieldSchema } from '@admin/common/form/types';
import { Button } from '@admin/common/ui/button';
import {
  FormControl,
  FormField,
  FormFieldBody,
  FormFieldHeader,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { NestedIconAction } from '@admin/common/ui/nested-icon-action';
import { Popover, PopoverContent, PopoverTrigger } from '@admin/common/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@admin/common/ui/select';
import { cn } from '@admin/common/utils/style';
import {
  decodeSelectFieldValue,
  encodeSelectFieldValue,
  readSelectValueType,
  singleSelectOptions,
} from './option-value';
import { t, useUiText } from '@admin/common/i18n';


function isMultipleSelect(props: unknown) {
  return Boolean(props && typeof props === 'object' && (props as { multiple?: unknown }).multiple === true);
}

function selectedValues(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export default function FormSelectControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  if (isMultipleSelect(fieldSchema.props)) {
    return <FormMultiSelectControl fieldSchema={fieldSchema} disabled={disabled} />;
  }
  return <FormSingleSelectControl fieldSchema={fieldSchema} disabled={disabled} />;
}

function FormSingleSelectControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const uiText = useUiText();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const valueType = readSelectValueType(boundFieldSchema.props);

  return (
    <FormField
      control={control}
      name={boundFieldSchema.name}
      render={({ field }) => {
        const encoded = encodeSelectFieldValue(field.value, valueType);
        const legacyOption = encoded ? fieldSchema.legacyOptions?.find((option) => option.value === encoded) : undefined;
        const clearable = boundFieldSchema.props?.clearable !== false;
        const showClear = clearable && !disabled && encoded !== '' && valueType !== 'boolean';

        return (
          <FormItem>
            <FormFieldHeader
              label={fieldSchema.label}
              required={fieldSchema.required}
              description={fieldSchema.description}
            />
            <FormFieldBody>
              <Select
                value={encoded}
                onValueChange={(next) =>
                  field.onChange(decodeSelectFieldValue(next, valueType))
                }
                disabled={disabled}
              >
                <FormControl>
                  <SelectTrigger className='w-full [&>[data-slot=select-value]]:min-w-0 [&>[data-slot=select-value]]:flex-1'>
                    <SelectValue
                      placeholder={fieldSchema.placeholder ? t(fieldSchema.placeholder) : t("Select {label}", { label: uiText(fieldSchema.label ?? "") })}
                    >
                      {legacyOption && selectOptionLabel(legacyOption, uiText)}
                    </SelectValue>
                    {showClear ? (
                      <NestedIconAction
                        label={t("Clear {label}", { label: uiText(fieldSchema.label ?? "") })}
                        disabled={disabled}
                        onAction={() => field.onChange("")}
                      >
                        <X className='size-4 text-muted-foreground hover:text-foreground' />
                      </NestedIconAction>
                    ) : null}
                  </SelectTrigger>
                </FormControl>
                <SelectContent position={legacyOption ? "popper" : undefined}>
                  {singleSelectOptions(fieldSchema.options, valueType).map((option) => (
                    <SelectItem
                      key={option.value}
                      value={option.value}
                      disabled={option.disabled}
                    >
                      {selectOptionLabel(option, uiText)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormFieldBody>
          </FormItem>
        );
      }}
    />
  );
}

function FormMultiSelectControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const uiText = useUiText();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const options = fieldSchema.options ?? [];
  const [open, setOpen] = useState(false);
  const clearable = boundFieldSchema.props?.clearable !== false;

  return (
    <FormField
      control={control}
      name={boundFieldSchema.name}
      render={({ field }) => {
        const selected = selectedValues(field.value);
        const selectedSet = new Set(selected);
        const labels = options
          .filter((option) => selectedSet.has(option.value))
          .map((option) => selectOptionLabel(option, uiText));
        const showClear = clearable && !disabled && selected.length > 0;

        const toggle = (option: FormFieldOption) => {
          if (option.disabled) return;
          const next = new Set(selected);
          if (next.has(option.value)) next.delete(option.value);
          else next.add(option.value);
          field.onChange(options.map((item) => item.value).filter((value) => next.has(value)));
        };

        return (
          <FormItem>
            <FormFieldHeader
              label={fieldSchema.label}
              required={fieldSchema.required}
              description={fieldSchema.description}
            />
            <FormFieldBody>
              <Popover open={open} onOpenChange={setOpen}>
                <FormControl>
                  <PopoverTrigger asChild>
                    <Button
                      type='button'
                      variant='outline'
                      disabled={disabled}
                      className={cn(
                        'h-9 w-full justify-between px-3 font-normal shadow-xs hover:bg-background',
                        labels.length > 0 ? 'text-foreground' : 'text-muted-foreground',
                      )}
                    >
                      <span className='min-w-0 flex-1 truncate text-left'>
                        {labels.length > 0
                          ? labels.join(', ')
                          : fieldSchema.placeholder ? t(fieldSchema.placeholder) : t("Select {label}", { label: uiText(fieldSchema.label ?? "") })}
                      </span>
                      <span className='ml-2 flex shrink-0 items-center'>
                        {showClear ? (
                          <NestedIconAction
                            label={t("Clear {label}", { label: uiText(fieldSchema.label ?? "") })}
                            disabled={disabled}
                            className='mr-2'
                            onAction={() => field.onChange([])}
                          >
                            <X className='size-4 text-muted-foreground hover:text-foreground' />
                          </NestedIconAction>
                        ) : null}
                        <ChevronDown className='size-4 text-muted-foreground' />
                      </span>
                    </Button>
                  </PopoverTrigger>
                </FormControl>
                <PopoverContent className='w-(--radix-popover-trigger-width) p-1' align='start' role='listbox' aria-multiselectable='true'>
                  {options.map((option) => {
                    const checked = selectedSet.has(option.value);
                    return (
                      <button
                        key={option.value}
                        type='button'
                        role='option'
                        aria-selected={checked}
                        disabled={disabled || option.disabled}
                        className='relative flex w-full items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-left text-sm outline-hidden hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50'
                        onClick={() => toggle(option)}
                      >
                        <span className='min-w-0 flex-1 truncate'>{selectOptionLabel(option, uiText)}</span>
                        {checked ? <Check className='absolute right-3 size-4' /> : null}
                      </button>
                    );
                  })}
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

function selectOptionLabel(option: FormFieldOption, resolve: (label: string) => string) {
  return option.literal ? option.label : resolve(option.label);
}
