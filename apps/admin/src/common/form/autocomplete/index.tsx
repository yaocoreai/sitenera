import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Loader2, X } from 'lucide-react';
import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';

import type {
  FormControlComponentProps,
  FormFieldOption,
  FormValueFieldSchema,
} from '@admin/common/form/types';
import { Badge } from '@admin/common/ui/badge';
import { Button } from '@admin/common/ui/button';
import { NestedIconAction } from '@admin/common/ui/nested-icon-action';
import { Checkbox } from '@admin/common/ui/checkbox';
import {
  FormControl,
  FormField,
  FormFieldBody,
  FormFieldHeader,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { Input } from '@admin/common/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@admin/common/ui/popover';
import { cn } from '@admin/common/utils/style';
import { t, useUiText } from '@admin/common/i18n';

function normalizeOptions(value: unknown, optionsByValue?: Record<string, FormFieldOption>): FormFieldOption[] {
  if (!value) return [];
  const items = Array.isArray(value) ? value : [value];
  
  return items.map(item => {
    if (typeof item === 'object' && item !== null && 'value' in item) {
      return item as FormFieldOption;
    }
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed) return null;
      return optionsByValue?.[trimmed] ?? { label: trimmed, value: trimmed };
    }
    return null;
  }).filter((item): item is FormFieldOption => item !== null);
}

export default function FormAutocompleteControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const uiText = useUiText();
  const { control } = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;

  const isMultiple = !!fieldSchema.props?.multiple;
  const emitValueOnly = fieldSchema.props?.emitValueOnly === true;
  const localOptions = useMemo(() => fieldSchema.options ?? [], [fieldSchema.options]);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [remoteOptions, setRemoteOptions] = useState<FormFieldOption[]>([]);
  const [loading, setLoading] = useState(false);
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const allAvailableOptions = useMemo(() => {
    const merged = [...localOptions];
    const seen = new Set(localOptions.map((option) => option.value));

    remoteOptions.forEach((option) => {
      if (!seen.has(option.value)) {
        merged.push(option);
        seen.add(option.value);
      }
    });

    return merged;
  }, [localOptions, remoteOptions]);

  const optionsByValue = useMemo(
    () =>
      Object.fromEntries(
        allAvailableOptions.map((option) => [option.value, option] satisfies [string, FormFieldOption]),
      ),
    [allAvailableOptions],
  );

  useEffect(() => {
    if (!fieldSchema.onSearch || !open) return;

    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }

    searchTimeoutRef.current = setTimeout(async () => {
      try {
        setLoading(true);
        const results = await fieldSchema.onSearch!(query);
        setRemoteOptions(results);
      } catch (error) {
        console.error(t("Autocomplete remote search failed:"), error);
      } finally {
        setLoading(false);
      }
    }, 300);

    return () => {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current);
      }
    };
  }, [query, fieldSchema.onSearch, open]);

  return (
    <FormField
      control={control}
      name={boundFieldSchema.name}
      render={({ field }) => {
        const value = field.value;
        const selectedOptions = normalizeOptions(value, optionsByValue);
        const selectedValues = selectedOptions.map((opt) => opt.value);
        const selectedValueSet = new Set(selectedValues);

        const filteredOptions = allAvailableOptions.filter((option) => {
          if (fieldSchema.onSearch) return true; // Skip local filtering when remote search is enabled.
          const searchText = `${option.label} ${option.value} ${option.description ?? ''}`.toLowerCase();
          return searchText.includes(query.trim().toLowerCase());
        });

        const displayOptions = selectedOptions.map((opt) => {
          return optionsByValue[opt.value] ?? opt;
        });

        const summaryText =
          displayOptions.length > 0
            ? displayOptions.map((option) => uiText(option.label)).join(', ')
            : fieldSchema.placeholder ? t(fieldSchema.placeholder) : t("Select {label}", { label: uiText(fieldSchema.label ?? "") });

        const handleSelect = (optionValue: string) => {
          const option = optionsByValue[optionValue] ?? { label: optionValue, value: optionValue };
          const { label, value: v, description } = option;
          const outputValue = emitValueOnly ? v : { label, value: v, description };

          if (isMultiple) {
            const nextOptions = selectedValueSet.has(optionValue)
              ? selectedOptions
                  .filter((item) => item.value !== optionValue)
                  .map((item) => (emitValueOnly ? item.value : item))
              : [...selectedOptions, option].map((item) => (emitValueOnly ? item.value : item));
            field.onChange(nextOptions);
          } else {
            field.onChange(outputValue);
            setOpen(false);
          }
        };

        const removeValue = (optionValue: string) => {
          if (isMultiple) {
            const nextOptions = selectedOptions
              .filter((item) => item.value !== optionValue)
              .map((item) => (emitValueOnly ? item.value : item));
            field.onChange(nextOptions);
          } else {
            field.onChange(emitValueOnly ? "" : null);
          }
        };

        return (
          <FormItem>
            <FormFieldHeader
              label={fieldSchema.label}
              required={fieldSchema.required}
              description={fieldSchema.description}
            />
            <FormFieldBody>
              <Popover
              open={open}
              onOpenChange={(nextOpen) => {
                setOpen(nextOpen);
                if (!nextOpen) {
                  setQuery('');
                  field.onBlur();
                }
              }}
            >
              <FormControl>
                <PopoverTrigger asChild>
                  <Button
                    ref={triggerRef}
                    type='button'
                    variant='outline'
                    disabled={disabled}
                    className={cn(
                      'h-auto min-h-9 w-full justify-between px-3 py-1 font-normal hover:bg-background',
                      displayOptions.length > 0 ? 'text-foreground' : 'text-muted-foreground',
                    )}
                  >
                    <div className='flex flex-wrap gap-1 items-center min-w-0 flex-1'>
                      {isMultiple && displayOptions.length > 0 ? (
                        displayOptions.map((option) => (
                          <Badge 
                            key={option.value} 
                            variant='secondary' 
                            className='max-w-[150px] truncate gap-1 pr-1 py-0 h-6'
                          >
                            <span className="truncate">{uiText(option.label)}</span>
                            <NestedIconAction
                              label={t("Remove {label}", { label: uiText(option.label) })}
                              disabled={disabled}
                              onAction={() => removeValue(option.value)}
                            >
                              <X className='size-3 shrink-0 opacity-50 hover:opacity-100' />
                            </NestedIconAction>
                          </Badge>
                        ))
                      ) : (
                        <span className='truncate text-left'>{summaryText}</span>
                      )}
                    </div>
                    <div className="flex items-center shrink-0 ml-2">
                      {displayOptions.length > 0 ? (
                        <NestedIconAction
                          label={t("Clear {label}", { label: uiText(fieldSchema.label ?? "") })}
                          disabled={disabled}
                          className='mr-2'
                          onAction={() => field.onChange(isMultiple ? [] : emitValueOnly ? "" : null)}
                        >
                          <X className='size-4 text-muted-foreground hover:text-foreground' />
                        </NestedIconAction>
                      ) : null}
                      <ChevronDown className='size-4 text-muted-foreground' />
                    </div>
                  </Button>
                </PopoverTrigger>
              </FormControl>
              <PopoverContent
                className='w-(--radix-popover-trigger-width) p-0'
                align='start'
                container={triggerRef.current?.closest<HTMLElement>('[data-slot="sheet-content"]')}
              >
                <div className='p-3'>
                  <div className='relative'>
                    <Input
                      autoFocus
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder={t("Search {label}", { label: uiText(fieldSchema.label ?? "") })}
                      disabled={disabled}
                      className={cn('h-9', fieldSchema.onSearch && 'pr-9')}
                    />
                    {loading && (
                      <div className='absolute right-3 top-1/2 -translate-y-1/2'>
                        <Loader2 className='size-4 animate-spin text-muted-foreground' />
                      </div>
                    )}
                  </div>
                </div>
                <div className='max-h-64 space-y-1 overflow-y-auto overscroll-contain border-t p-1'>
                  {filteredOptions.length > 0 ? (
                    filteredOptions.map((option) => {
                      const checked = selectedValueSet.has(option.value);

                      return (
                        <button
                          key={option.value}
                          type='button'
                          className={cn(
                            'flex w-full items-center gap-3 rounded-sm px-2 py-1 text-left text-sm transition hover:bg-accent hover:text-accent-foreground',
                            option.disabled && 'cursor-not-allowed opacity-50',
                            !isMultiple && checked && 'bg-accent/50'
                          )}
                          onClick={() => handleSelect(option.value)}
                          disabled={disabled || option.disabled}
                        >
                          {isMultiple && (
                            <Checkbox checked={checked} disabled={disabled || option.disabled} className="pointer-events-none" />
                          )}
                          <span className='flex min-w-0 flex-1 flex-col'>
                            <span className='truncate font-medium'>{uiText(option.label)}</span>
                            {option.description ? (
                              <span className='truncate text-xs text-muted-foreground'>
                                {option.description ? uiText(option.description) : null}
                              </span>
                            ) : null}
                          </span>
                          {checked && !isMultiple && (
                            <Check className='size-4 shrink-0 text-primary' />
                          )}
                          {checked && isMultiple && (
                             <Check className='size-4 shrink-0 text-primary opacity-0 group-hover:opacity-100' />
                          )}
                        </button>
                      );
                    })
                  ) : (
                    <div className='px-2 py-6 text-center text-sm text-muted-foreground'>
                      {loading ? t("Searching...") : t("No matching options")}
                    </div>
                  )}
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
