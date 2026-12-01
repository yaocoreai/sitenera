import * as React from 'react';
import { Paintbrush, Plus, Trash2 } from 'lucide-react';

import {
  DEFAULT_SOLID_PRESETS,
  MAX_GRADIENT_STOPS,
  MIN_GRADIENT_STOPS,
  addGradientStop,
  checkerboardBackground,
  parseLinearGradient,
  removeGradientStop,
  rgbaToHex,
  serializeLinearGradient,
  sortGradientStops,
  updateGradientStopColor,
  updateGradientStopOffset,
  type LinearGradientValue,
} from '@admin/common/color';
import { Button } from '@admin/common/ui/button';
import { Input } from '@admin/common/ui/input';
import { Slider } from '@admin/common/ui/slider';
import {
  COLOR_PRESET_SWATCH_HEIGHT_CLASS,
  SolidColorPicker,
} from '@admin/common/ui/solid-color-picker';
import { cn } from '@admin/common/utils/style';
import { t } from '@admin/common/i18n';

export type GradientColorPickerProps = {
  value: LinearGradientValue;
  onChange: (value: LinearGradientValue) => void;
  presets?: string[];
  className?: string;
  editingColor?: boolean;
  onColorEditingChange?: (editing: boolean) => void;
};

export function GradientColorPicker({
  value,
  onChange,
  presets = [],
  className,
  editingColor = false,
  onColorEditingChange,
}: GradientColorPickerProps) {
  const sortedStops = sortGradientStops(value.stops);
  const [selectedStopId, setSelectedStopId] = React.useState(sortedStops[0]?.id ?? '');
  const [selectedIndex, setSelectedIndex] = React.useState(0);

  const selectedById = sortedStops.find((stop) => stop.id === selectedStopId);
  const fallbackIndex = Math.min(Math.max(selectedIndex, 0), Math.max(sortedStops.length - 1, 0));
  const selectedStop = selectedById ?? sortedStops[fallbackIndex] ?? null;

  if (selectedStop && selectedStop.id !== selectedStopId) {
    setSelectedStopId(selectedStop.id);
    setSelectedIndex(sortedStops.findIndex((stop) => stop.id === selectedStop.id));
  }

  const selectStop = (stopId: string) => {
    setSelectedStopId(stopId);
    const index = sortedStops.findIndex((stop) => stop.id === stopId);
    if (index >= 0) setSelectedIndex(index);
  };

  const setColorEditing = (editing: boolean) => {
    onColorEditingChange?.(editing);
  };

  const previewCss = serializeLinearGradient(value);

  if (editingColor && selectedStop) {
    return (
      <div className={cn(className)}>
        <SolidColorPicker
          value={selectedStop.color}
          onBack={() => setColorEditing(false)}
          onChange={(color) => {
            if (color === 'transparent') {
              onChange(
                updateGradientStopColor(value, selectedStop.id, {
                  r: 0,
                  g: 0,
                  b: 0,
                  a: 0,
                }),
              );
              return;
            }
            onChange(updateGradientStopColor(value, selectedStop.id, color));
          }}
          allowTransparent={false}
          presets={DEFAULT_SOLID_PRESETS}
        />
      </div>
    );
  }

  return (
    <div className={cn('flex flex-col gap-3', className)}>
      {presets.length > 0 ? (
        <div className="grid grid-cols-3 gap-1.5">
          {presets.map((preset) => {
            const selected = previewCss === preset;
            return (
              <button
                key={preset}
                type="button"
                title={preset}
                className={cn(
                  COLOR_PRESET_SWATCH_HEIGHT_CLASS,
                  'w-full cursor-pointer rounded-md border border-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                  selected && 'ring-2 ring-ring ring-offset-1',
                )}
                style={{ background: preset }}
                onClick={() => {
                  const gradient = parseLinearGradient(preset);
                  if (gradient) onChange(gradient);
                }}
              />
            );
          })}
        </div>
      ) : null}

      <div
        className="h-10 overflow-hidden rounded-md border border-border"
        style={{ background: `${previewCss}, ${checkerboardBackground()}` }}
      />

      <GradientStopTrack
        stops={sortedStops}
        selectedStopId={selectedStop?.id}
        onSelect={selectStop}
        onOffsetChange={(stopId, offset) => onChange(updateGradientStopOffset(value, stopId, offset))}
      />

      <div className="flex items-center gap-2">
        <span className="w-12 shrink-0 text-xs text-muted-foreground">{t("Angle")}</span>
        <Slider
          min={0}
          max={360}
          step={1}
          value={[Math.round(value.angle)]}
          onValueChange={(vals) => onChange({ ...value, angle: vals[0] ?? 0 })}
          className="flex-1"
        />
        <Input
          value={String(Math.round(value.angle))}
          onChange={(event) => {
            const next = Number.parseInt(event.target.value, 10);
            if (Number.isNaN(next)) return;
            onChange({ ...value, angle: ((next % 360) + 360) % 360 });
          }}
          className="h-8 w-14 px-2 text-xs"
        />
      </div>

      <div className="grid grid-cols-3 gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full"
          disabled={!selectedStop}
          onClick={() => setColorEditing(true)}
        >
          <Paintbrush className="size-3.5" />
          {t("Change")}</Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full"
          disabled={value.stops.length >= MAX_GRADIENT_STOPS}
          onClick={() => {
            const next = addGradientStop(value);
            onChange(next);
            const created = next.stops.find(
              (stop) => !value.stops.some((existing) => existing.id === stop.id),
            );
            if (created) selectStop(created.id);
          }}
        >
          <Plus className="size-3.5" />
          {t("Stop")}</Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full"
          disabled={!selectedStop || value.stops.length <= MIN_GRADIENT_STOPS}
          onClick={() => {
            if (!selectedStop) return;
            const next = removeGradientStop(value, selectedStop.id);
            onChange(next);
            const nextIndex = Math.min(selectedIndex, next.stops.length - 1);
            const nextId = sortGradientStops(next.stops)[Math.max(nextIndex, 0)]?.id ?? '';
            setSelectedIndex(Math.max(nextIndex, 0));
            selectStop(nextId);
          }}
        >
          <Trash2 className="size-3.5" />
          {t("Remove")}</Button>
      </div>
    </div>
  );
}

function GradientStopTrack({
  stops,
  selectedStopId,
  onSelect,
  onOffsetChange,
}: {
  stops: LinearGradientValue['stops'];
  selectedStopId?: string;
  onSelect: (stopId: string) => void;
  onOffsetChange: (stopId: string, offset: number) => void;
}) {
  const trackRef = React.useRef<HTMLDivElement>(null);

  const readOffset = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.min(100, Math.max(0, ((clientX - rect.left) / rect.width) * 100));
  };

  return (
    <div className="flex items-center gap-2">
      <span className="w-9 shrink-0 text-xs text-muted-foreground">{t("Start")}</span>
      <div ref={trackRef} className="relative h-6 min-w-0 flex-1">
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-muted" />
        {stops.map((stop) => (
          <button
            key={stop.id}
            type="button"
            title={`${Math.round(stop.offset)}%`}
            className={cn(
              'absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background shadow-sm',
              selectedStopId === stop.id ? 'ring-2 ring-ring' : 'ring-1 ring-border',
            )}
            style={{
              left: `${stop.offset}%`,
              background: `linear-gradient(${rgbaToHex(stop.color)}, ${rgbaToHex(stop.color)}), ${checkerboardBackground()}`,
            }}
            onPointerDown={(event) => {
              event.preventDefault();
              onSelect(stop.id);
              const target = event.currentTarget;
              target.setPointerCapture(event.pointerId);
              const handleMove = (moveEvent: PointerEvent) => {
                onOffsetChange(stop.id, readOffset(moveEvent.clientX));
              };
              const handleUp = () => {
                target.releasePointerCapture(event.pointerId);
                target.removeEventListener('pointermove', handleMove);
                target.removeEventListener('pointerup', handleUp);
              };
              target.addEventListener('pointermove', handleMove);
              target.addEventListener('pointerup', handleUp);
            }}
          />
        ))}
      </div>
      <span className="w-7 shrink-0 text-right text-xs text-muted-foreground">{t("End")}</span>
    </div>
  );
}
