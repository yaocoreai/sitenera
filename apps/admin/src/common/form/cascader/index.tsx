import { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Search, Trash2, X } from 'lucide-react';
import type { FieldValues } from 'react-hook-form';
import { useFormContext } from 'react-hook-form';

import { useFormSize } from '@admin/common/form/form-size';
import type {
  FormControlComponentProps,
  FormFieldOption,
  FormValueFieldSchema,
} from '@admin/common/form/types';
import { Badge } from '@admin/common/ui/badge';
import { Button } from '@admin/common/ui/button';
import { Checkbox } from '@admin/common/ui/checkbox';
import {
  FormControl,
  FormField,
  FormFieldBody,
  FormFieldHeader,
  FormItem,
  FormMessage,
} from '@admin/common/ui/form';
import { NestedIconAction } from '@admin/common/ui/nested-icon-action';
import { Input } from '@admin/common/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@admin/common/ui/popover';
import { cn } from '@admin/common/utils/style';
import { useT } from '@admin/common/i18n';
import { msg } from "@admin/common/i18n";
import { selectableCascaderPaths } from "./options";

interface CascaderProps {
  options: FormFieldOption[];
  value?: string | string[];
  onChange: (value: string | string[]) => void;
  multiple?: boolean;
  placeholder?: string;
  disabled?: boolean;
  label?: string;
  clearable?: boolean;
  onDeleteOption?: (value: string) => void;
  canDeleteOption?: (value: string) => boolean;
}

export function Cascader({
  options,
  value,
  onChange,
  multiple = false,
  placeholder,
  disabled = false,
  label,
  clearable = true,
  onDeleteOption,
  canDeleteOption,
}: CascaderProps) {
  const t = useT();
  const triggerHeight = useFormSize() === 'sm' ? 'h-8' : 'h-9';
  const [open, setOpen] = useState(false);
  const [activePath, setActivePath] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');

  // Finds a path by value.
  const findPathByValue = useMemo(() => {
    const memo: Record<string, string[]> = {};
    const traverse = (opts: FormFieldOption[], currentPath: string[]) => {
      opts.forEach((opt) => {
        const path = [...currentPath, opt.value];
        memo[opt.value] = path;
        if (opt.children) {
          traverse(opt.children, path);
        }
      });
    };
    traverse(options, []);
    return (val: string) => memo[val] || [];
  }, [options]);

  // Gets the selected label path.
  const getLabelsByPath = (path: string[], currentOptions: FormFieldOption[]): string[] => {
    const labels: string[] = [];
    let opts = currentOptions;
    for (const val of path) {
      const opt = opts.find((o) => o.value === val);
      if (opt) {
        labels.push(cascaderOptionLabel(opt, t));
        opts = opt.children || [];
      } else {
        break;
      }
    }
    return labels;
  };

  // Gets the display text.
  const summaryText = useMemo(() => {
    if (!value || (Array.isArray(value) && value.length === 0)) return t(placeholder || msg("Select"));

    if (multiple) {
      const values = value as string[];
      if (values.length === 0) return t(placeholder || msg("Select"));
      return t("{count} selected", { count: values.length });
    } else {
      const val = value as string;
      const path = findPathByValue(val);
      const labels = getLabelsByPath(path, options);
      return labels.length > 0 ? labels.join(' / ') : t(placeholder || msg("Select"));
    }
  }, [findPathByValue, multiple, options, placeholder, t, value]);

  // Gets options for each level.
  const levels = useMemo(() => {
    const result: FormFieldOption[][] = [options];
    let currentOptions = options;
    for (const val of activePath) {
      const opt = currentOptions.find((o) => o.value === val);
      if (opt && opt.children && opt.children.length > 0) {
        result.push(opt.children);
        currentOptions = opt.children;
      } else {
        break;
      }
    }
    return result;
  }, [options, activePath]);

  // Determines whether an option is selected.
  const isSelected = (path: string[]) => {
    const leafValue = path[path.length - 1];
    if (multiple) {
      const values = (value as string[]) || [];
      return values.includes(leafValue);
    } else {
      return value === leafValue;
    }
  };

  const handleSelect = (path: string[], hasChildren: boolean) => {
    const leafValue = path[path.length - 1];
    if (hasChildren) {
      setActivePath(path);
    } else {
      if (multiple) {
        const currentValues = (value as string[]) || [];
        if (currentValues.includes(leafValue)) {
          onChange(currentValues.filter((v) => v !== leafValue));
        } else {
          onChange([...currentValues, leafValue]);
        }
      } else {
        onChange(leafValue);
        setOpen(false);
      }
    }
  };

  const removeValue = (leafValue: string) => {
    if (multiple) {
      const currentValues = (value as string[]) || [];
      onChange(currentValues.filter((v) => v !== leafValue));
    } else {
      onChange('');
    }
  };

  // Implements search.
  const searchResults = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    if (!needle) return [];
    return selectableCascaderPaths(options).flatMap((items) => {
      const labels = items.map((item) => cascaderOptionLabel(item, t));
      if (!labels.join(' / ').toLowerCase().includes(needle)) return [];
      return [{ path: items.map(({ value }) => value), labels }];
    });
  }, [options, searchQuery, t]);

  const hasValue = multiple
    ? Array.isArray(value) && value.length > 0
    : Boolean(value);

  function deleteAction(optionValue: string, optionLabel: string) {
    if (!onDeleteOption || disabled || !(canDeleteOption?.(optionValue) ?? true)) return null;
    const actionLabel = t("Delete {label}", { label: optionLabel });
    return (
      <Button
        aria-label={actionLabel}
        className='mr-1 text-muted-foreground hover:text-destructive'
        onClick={() => {
          setOpen(false);
          onDeleteOption(optionValue);
        }}
        size='icon-xs'
        title={actionLabel}
        type='button'
        variant='ghost'
      >
        <Trash2 className='size-4' />
      </Button>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (v) {
          // Locate the selected option when opening a single-select cascader.
          if (!multiple && value && typeof value === 'string') {
            const path = findPathByValue(value);
            setActivePath(path.slice(0, -1));
          } else {
            setActivePath([]);
          }
          setSearchQuery('');
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type='button'
          variant='outline'
          role='combobox'
          aria-expanded={open}
          aria-label={label ? `${t(label)}: ${summaryText}` : undefined}
          className={cn(
            triggerHeight,
            'w-full justify-between px-3 py-0 font-normal',
            !hasValue ? 'text-muted-foreground' : 'text-foreground',
            disabled && 'cursor-not-allowed opacity-50',
          )}
          disabled={disabled}
        >
          <span className='min-w-0 flex-1 truncate text-left'>{summaryText}</span>
          <div className='ml-2 flex shrink-0 items-center'>
            {hasValue && clearable ? (
              <NestedIconAction
                label={t("Clear {label}", { label: label ?? 'selection' })}
                disabled={disabled}
                className='mr-2'
                onAction={() => onChange(multiple ? [] : '')}
              >
                <X className='size-4 text-muted-foreground hover:text-foreground' />
              </NestedIconAction>
            ) : null}
            <ChevronDown
              className={cn(
                'size-4 opacity-50 transition-transform duration-200',
                open ? 'rotate-180' : '',
              )}
            />
          </div>
        </Button>
      </PopoverTrigger>
      <PopoverContent className={cn(
        'w-(--radix-popover-trigger-width) p-0',
        options.some((option) => option.children?.length) && 'min-w-[min(22rem,var(--radix-popover-content-available-width))]',
      )} align='start'>
        <div className='flex flex-col'>
          <div className='space-y-3 p-3'>
            <div className='relative'>
              <Search className='absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground' />
              <Input
                className='pl-9'
                placeholder={t("Search...")}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            {multiple && Array.isArray(value) && value.length > 0 && (
              <div className='flex flex-wrap gap-2'>
                {(value as string[]).map((val) => {
                  const path = findPathByValue(val);
                  return (
                    <Badge key={val} variant='secondary' className='gap-1 pr-1'>
                      <span className='truncate'>{getLabelsByPath(path, options).join(' / ')}</span>
                      <button
                        type='button'
                        className='rounded-sm p-0.5 opacity-70 transition hover:opacity-100 focus-visible:outline-none'
                        onClick={(e) => {
                          e.stopPropagation();
                          removeValue(val);
                        }}
                      >
                        <X className='size-3' />
                      </button>
                    </Badge>
                  );
                })}
              </div>
            )}
          </div>

          {searchQuery ? (
            <div className='h-72 w-full border-t overflow-y-auto'>
              <div className='p-1'>
                {searchResults.length > 0 ? (
                  searchResults.map((result) => {
                    const selected = isSelected(result.path);
                    return (
                      <div className='flex items-center gap-1' key={JSON.stringify(result.path)}>
                      <button
                        type='button'
                        className={cn(
                          'flex min-w-0 flex-1 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground',
                          selected && 'bg-accent text-accent-foreground',
                        )}
                        onClick={() => {
                          handleSelect(result.path, false);
                          setSearchQuery('');
                        }}
                      >
                        {multiple && (
                          <Checkbox checked={selected} className='size-4' />
                        )}
                        <span className='flex-1 truncate'>{result.labels.join(' / ')}</span>
                        {selected && !multiple && <Check className='size-4' />}
                      </button>
                      {deleteAction(result.path.at(-1)!, result.labels.join(' / '))}
                      </div>
                    );
                  })
                ) : (
                  <div className='py-6 text-center text-sm text-muted-foreground'>{t("No results found")}</div>
                )}
              </div>
            </div>
          ) : (
            <div className='flex h-72 divide-x overflow-hidden border-t'>
              {levels.map((levelOptions, index) => (
                <div key={index} className='h-full min-w-0 flex-1 overflow-y-auto'>
                  <div className='p-1'>
                    {levelOptions.map((opt) => {
                      const currentPath = [...activePath.slice(0, index), opt.value];
                      const hasChildren = !!opt.children && opt.children.length > 0;
                      const isActive = activePath[index] === opt.value;
                      const selected = isSelected(currentPath);

                      return (
                        <div className='flex items-center gap-1' key={opt.value}>
                          <button
                            className={cn(
                              'flex min-w-0 flex-1 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground',
                              isActive && 'bg-accent/50 text-accent-foreground',
                              selected && 'text-primary font-medium',
                              opt.disabled && 'cursor-not-allowed opacity-50',
                            )}
                            onClick={() => !opt.disabled && handleSelect(currentPath, hasChildren)}
                            onMouseEnter={() => !opt.disabled && hasChildren && setActivePath(currentPath)}
                            type='button'
                          >
                            {multiple && !hasChildren && (
                              <Checkbox checked={selected} className='size-4' />
                            )}
                            <span className='flex-1 truncate'>{cascaderOptionLabel(opt, t)}</span>
                            {hasChildren ? (
                              <ChevronRight className='size-4 opacity-50' />
                            ) : selected && !multiple ? (
                              <Check className='size-4' />
                            ) : null}
                          </button>
                          {!hasChildren && !opt.disabled && deleteAction(opt.value, cascaderOptionLabel(opt, t))}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export default function FormCascaderControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const multiple = boundFieldSchema.props?.multiple === true;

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
              <Cascader
                options={fieldSchema.options || []}
                value={field.value}
                onChange={field.onChange}
                multiple={multiple}
                placeholder={fieldSchema.placeholder}
                disabled={disabled}
                label={fieldSchema.label}
                clearable={boundFieldSchema.props?.clearable !== false}
              />
            </FormControl>
            <FormMessage />
          </FormFieldBody>
        </FormItem>
      )}
    />
  );
}

function cascaderOptionLabel(option: FormFieldOption, translate: (text: string) => string) {
  return option.literal ? option.label : translate(option.label);
}
