import * as React from 'react';
import { Clock, X } from 'lucide-react';

import { Button } from '@admin/common/ui/button';
import { NestedIconAction } from '@admin/common/ui/nested-icon-action';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@admin/common/ui/popover';
import { cn } from '@admin/common/utils/style';
import { t } from '@admin/common/i18n';


export interface TimePickerProps {
  value?: string | null; // HH:mm:ss or HH:mm
  onChange?: (value: string) => void;
  className?: string;
  placeholder?: string;
  useSeconds?: boolean;
  disabled?: boolean;
  /** Nested datetime-range pickers pass false. Single datetime clears the whole field via onChange(''). */
  clearable?: boolean;
}

export function TimePicker({
  value = '',
  onChange,
  className,
  placeholder = 'Select time',
  useSeconds = false,
  disabled = false,
  clearable = true,
}: TimePickerProps) {
  const [isOpen, setIsOpen] = React.useState(false);
  const normalizedValue = typeof value === 'string' ? value : '';

  const hours = Array.from({ length: 24 }, (_, i) => i.toString().padStart(2, '0'));
  const minutes = Array.from({ length: 60 }, (_, i) => i.toString().padStart(2, '0'));
  const seconds = Array.from({ length: 60 }, (_, i) => i.toString().padStart(2, '0'));

  const parts = normalizedValue.split(':');
  const selectedHour = parts[0] || '00';
  const selectedMinute = parts[1] || '00';
  const selectedSecond = parts[2] || '00';

  const handleTimeChange = (type: 'hour' | 'minute' | 'second', val: string) => {
    let newHour = selectedHour;
    let newMinute = selectedMinute;
    let newSecond = selectedSecond;

    if (type === 'hour') newHour = val;
    if (type === 'minute') newMinute = val;
    if (type === 'second') newSecond = val;

    const newValue = useSeconds || (parts[2] !== undefined && /^[0-5]\d$/.test(parts[2]))
      ? `${newHour}:${newMinute}:${newSecond}`
      : `${newHour}:${newMinute}`;
    
    onChange?.(newValue);
  };

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          className={cn(
            'w-full justify-start text-left font-normal px-3',
            !normalizedValue && 'text-muted-foreground',
            className
          )}
        >
          <Clock className="mr-2 h-4 w-4 shrink-0 opacity-50" />
          <span className="flex-1 truncate text-left">
            {normalizedValue || t(placeholder)}
          </span>
          {clearable && normalizedValue ? (
            <NestedIconAction
              label={t("Clear time")}
              disabled={disabled}
              onAction={() => {
                setIsOpen(false);
                onChange?.('');
              }}
            >
              <X className="size-4 text-muted-foreground hover:text-foreground" />
            </NestedIconAction>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <div className="flex h-64 divide-x overflow-hidden">
          <TimeColumn
            values={hours}
            selected={selectedHour}
            onSelect={(hour) => handleTimeChange('hour', hour)}
          />
          <TimeColumn
            values={minutes}
            selected={selectedMinute}
            onSelect={(minute) => handleTimeChange('minute', minute)}
          />
          {useSeconds ? (
            <TimeColumn
              values={seconds}
              selected={selectedSecond}
              onSelect={(second) => handleTimeChange('second', second)}
            />
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function TimeColumn({
  values,
  selected,
  onSelect,
}: {
  values: readonly string[];
  selected: string;
  onSelect: (value: string) => void;
}) {
  return (
    <div
      className="h-full min-h-0 w-16 overflow-y-auto overscroll-contain"
      onWheel={(event) => event.stopPropagation()}
    >
      <div className="flex flex-col p-1">
        {values.map((value) => (
          <Button
            key={value}
            type="button"
            variant={selected === value ? 'secondary' : 'ghost'}
            className="h-8 w-full justify-center text-xs font-normal"
            onClick={() => onSelect(value)}
          >
            {value}
          </Button>
        ))}
      </div>
    </div>
  );
}
