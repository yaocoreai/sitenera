import * as React from 'react';
import { ArrowLeft, ChevronDown } from 'lucide-react';

import {
  DEFAULT_SOLID_PRESETS,
  checkerboardBackground,
  formatSolidInput,
  hsvaToRgba,
  parseSolidColor,
  parseSolidInput,
  rgbaToHex,
  rgbToHsva,
  solidCssBackground,
  solidValuesEqual,
  type HsvaColor,
  type RgbaColor,
  type SolidInputFormat,
  type SolidValue,
} from '@admin/common/color';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@admin/common/ui/dropdown-menu';
import { Input } from '@admin/common/ui/input';
import { cn } from '@admin/common/utils/style';
import { t } from '@admin/common/i18n';
import { msg } from "@admin/common/i18n";

/** Matches Solid tab content width inside `w-80` popover with `p-3`. */
export const SOLID_COLOR_PICKER_WIDTH_CLASS = 'w-[18.5rem]';

/** Solid preset is 7-col `gap-1.5` inside `SOLID_COLOR_PICKER_WIDTH_CLASS`. */
export const COLOR_PRESET_SWATCH_HEIGHT_CLASS = 'h-[calc((18.5rem-2.25rem)/7)]';

const FORMAT_LABELS: Record<SolidInputFormat, string> = {
  hex: msg('HEX'),
  rgb: msg('RGB'),
  hsl: msg('HSL'),
};

const formatPlaceholders = {
  hex: '#000000',
  rgb: 'rgb(...)',
  hsl: 'hsl(...)',
} satisfies Record<SolidInputFormat, string>;

export type SolidColorPickerProps = {
  value: SolidValue;
  onChange: (value: SolidValue) => void;
  presets?: string[];
  allowTransparent?: boolean;
  /** Replaces the transparent preset slot with a back control. */
  onBack?: () => void;
  className?: string;
};

export function SolidColorPicker({
  value,
  onChange,
  presets = DEFAULT_SOLID_PRESETS,
  allowTransparent = true,
  onBack,
  className,
}: SolidColorPickerProps) {
  const rgba = value === 'transparent' ? { r: 0, g: 0, b: 0, a: 0 } : value;
  const [hsva, setHsva] = React.useState<HsvaColor>(() => rgbToHsva(rgba));
  const [format, setFormat] = React.useState<SolidInputFormat>('hex');
  const [textDraft, setTextDraft] = React.useState(() => formatSolidInput(value, 'hex'));
  const [prevValue, setPrevValue] = React.useState(value);

  if (!solidValuesEqual(value, prevValue)) {
    setPrevValue(value);
    if (value === 'transparent') {
      setHsva((current) => ({ ...current, a: 0 }));
      setTextDraft('transparent');
    } else {
      const nextHsva = rgbToHsva(value);
      setHsva((current) => ({
        ...nextHsva,
        h: nextHsva.s < 0.01 ? current.h : nextHsva.h,
      }));
      setTextDraft(formatSolidInput(value, format));
    }
  }

  const emitHsva = (next: HsvaColor) => {
    setHsva(next);
    const color = hsvaToRgba(next);
    setTextDraft(formatSolidInput(color, format));
    onChange(color);
  };

  const changeFormat = (nextFormat: SolidInputFormat) => {
    setFormat(nextFormat);
    setTextDraft(formatSolidInput(value, nextFormat));
  };

  const visiblePresets = allowTransparent
    ? presets
    : presets.filter((preset) => preset !== 'transparent');
  const showPresetGrid = visiblePresets.length > 0 || Boolean(onBack);

  return (
    <div className={cn('flex flex-col gap-3', className)}>
      {showPresetGrid ? (
        <div className="grid grid-cols-7 gap-1.5">
          {onBack ? (
            <button
              type="button"
              title={t("Back")}
              className="flex aspect-square w-full cursor-pointer items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onClick={onBack}
            >
              <ArrowLeft className="size-4" />
            </button>
          ) : null}
          {visiblePresets.map((preset) => {
            const parsed = parseSolidColor(preset);
            if (!parsed) return null;
            if (parsed === 'transparent' && !allowTransparent) return null;
            const selected = solidValuesEqual(value, parsed);
            return (
              <button
                key={preset}
                type="button"
                title={preset}
                className={cn(
                  'aspect-square w-full cursor-pointer rounded-md border border-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                  selected && 'ring-2 ring-ring ring-offset-1',
                )}
                style={{ background: solidCssBackground(parsed) }}
                onClick={() => {
                  onChange(parsed);
                  if (parsed !== 'transparent') {
                    setHsva(rgbToHsva(parsed));
                    setTextDraft(formatSolidInput(parsed, format));
                  } else {
                    setHsva((current) => ({ ...current, a: 0 }));
                    setTextDraft('transparent');
                  }
                }}
              />
            );
          })}
        </div>
      ) : null}

      <SaturationValueArea hsva={hsva} onChange={emitHsva} />

      <div className="flex flex-col gap-2">
        <HueSlider hue={hsva.h} onChange={(h) => emitHsva({ ...hsva, h })} />
        <OpacitySlider hsva={hsva} onChange={(a) => emitHsva({ ...hsva, a })} />
      </div>

      <div className="flex items-center gap-2">
        <div
          className="h-8 w-10 shrink-0 rounded-md border border-input shadow-xs"
          style={{
            background:
              value === 'transparent'
                ? checkerboardBackground()
                : `linear-gradient(${rgbaToHex(rgba)}, ${rgbaToHex(rgba)}), ${checkerboardBackground()}`,
          }}
        />
        <div className="flex h-8 min-w-0 flex-1 items-center overflow-hidden rounded-md border border-input shadow-xs">
          <Input
            value={textDraft}
            onChange={(event) => setTextDraft(event.target.value)}
            onBlur={() =>
              commitColorText(textDraft, format, allowTransparent, onChange, setHsva, setTextDraft, value)
            }
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                commitColorText(
                  textDraft,
                  format,
                  allowTransparent,
                  onChange,
                  setHsva,
                  setTextDraft,
                  value,
                );
              }
            }}
            placeholder={formatPlaceholders[format]}
            className="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-2 font-mono text-xs shadow-none focus-visible:ring-0"
          />
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex h-full shrink-0 items-center gap-0.5 border-l border-input px-1.5 text-[10px] font-medium text-muted-foreground hover:bg-muted/60"
              >
                {FORMAT_LABELS[format]}
                <ChevronDown className="size-3 opacity-70" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="z-60 min-w-24">
              <DropdownMenuRadioGroup
                value={format}
                onValueChange={(next) => changeFormat(next as SolidInputFormat)}
              >
                {(Object.keys(FORMAT_LABELS) as SolidInputFormat[]).map((item) => (
                  <DropdownMenuRadioItem key={item} value={item}>{t(FORMAT_LABELS[item])}</DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );
}

function commitColorText(
  draft: string,
  format: SolidInputFormat,
  allowTransparent: boolean,
  onChange: (value: SolidValue) => void,
  setHsva: React.Dispatch<React.SetStateAction<HsvaColor>>,
  setTextDraft: (value: string) => void,
  current: SolidValue,
) {
  const trimmed = draft.trim();
  if (allowTransparent && trimmed.toLowerCase() === 'transparent') {
    onChange('transparent');
    setTextDraft('transparent');
    return;
  }

  const parsed = parseSolidInput(format, trimmed);

  if (!parsed || parsed === 'transparent') {
    setTextDraft(formatSolidInput(current, format));
    return;
  }

  onChange(parsed);
  setHsva(rgbToHsva(parsed));
  setTextDraft(formatSolidInput(parsed, format));
}

function SaturationValueArea({
  hsva,
  onChange,
}: {
  hsva: HsvaColor;
  onChange: (value: HsvaColor) => void;
}) {
  const areaRef = React.useRef<HTMLDivElement>(null);

  const updateFromPointer = (clientX: number, clientY: number) => {
    const rect = areaRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const s = Math.min(100, Math.max(0, ((clientX - rect.left) / rect.width) * 100));
    const v = Math.min(100, Math.max(0, (1 - (clientY - rect.top) / rect.height) * 100));
    onChange({ ...hsva, s, v });
  };

  return (
    <div
      ref={areaRef}
      className="relative aspect-[5/3] w-full cursor-crosshair overflow-hidden rounded-md border border-border"
      style={{ backgroundColor: `hsl(${hsva.h}, 100%, 50%)` }}
      onPointerDown={(event) => {
        event.preventDefault();
        const target = event.currentTarget;
        target.setPointerCapture(event.pointerId);
        updateFromPointer(event.clientX, event.clientY);
        const handleMove = (moveEvent: PointerEvent) => {
          updateFromPointer(moveEvent.clientX, moveEvent.clientY);
        };
        const handleUp = () => {
          target.releasePointerCapture(event.pointerId);
          target.removeEventListener('pointermove', handleMove);
          target.removeEventListener('pointerup', handleUp);
        };
        target.addEventListener('pointermove', handleMove);
        target.addEventListener('pointerup', handleUp);
      }}
    >
      <div className="absolute inset-0 bg-[linear-gradient(to_right,#fff,transparent)]" />
      <div className="absolute inset-0 bg-[linear-gradient(to_top,#000,transparent)]" />
      <div
        className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
        style={{
          left: `${hsva.s}%`,
          top: `${100 - hsva.v}%`,
          background: rgbaToHex(hsvaToRgba({ ...hsva, a: 1 })),
        }}
      />
    </div>
  );
}

function HueSlider({
  hue,
  onChange,
}: {
  hue: number;
  onChange: (hue: number) => void;
}) {
  const trackRef = React.useRef<HTMLDivElement>(null);

  const update = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    onChange(Math.min(360, Math.max(0, ((clientX - rect.left) / rect.width) * 360)));
  };

  return (
    <div className="flex items-center gap-2">
      <span className="w-10 text-xs text-muted-foreground">{t("Hue")}</span>
      <div
        ref={trackRef}
        className="relative h-3 flex-1 cursor-pointer rounded-full border border-border"
        style={{
          background:
            'linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)',
        }}
        onPointerDown={(event) => {
          event.preventDefault();
          const target = event.currentTarget;
          target.setPointerCapture(event.pointerId);
          update(event.clientX);
          const handleMove = (moveEvent: PointerEvent) => update(moveEvent.clientX);
          const handleUp = () => {
            target.releasePointerCapture(event.pointerId);
            target.removeEventListener('pointermove', handleMove);
            target.removeEventListener('pointerup', handleUp);
          };
          target.addEventListener('pointermove', handleMove);
          target.addEventListener('pointerup', handleUp);
        }}
      >
        <div
          className="pointer-events-none absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
          style={{ left: `${(hue / 360) * 100}%`, background: `hsl(${hue}, 100%, 50%)` }}
        />
      </div>
    </div>
  );
}

function OpacitySlider({
  hsva,
  onChange,
}: {
  hsva: HsvaColor;
  onChange: (alpha: number) => void;
}) {
  const trackRef = React.useRef<HTMLDivElement>(null);
  const opaque = rgbaToHex(hsvaToRgba({ ...hsva, a: 1 }));

  const update = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    onChange(Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)));
  };

  return (
    <div className="flex items-center gap-2">
      <span className="w-10 text-xs text-muted-foreground">{t("Alpha")}</span>
      <div
        ref={trackRef}
        className="relative h-3 flex-1 cursor-pointer rounded-full border border-border"
        style={{
          backgroundImage: `linear-gradient(to right, transparent, ${opaque}), ${checkerboardBackground()}`,
        }}
        onPointerDown={(event) => {
          event.preventDefault();
          const target = event.currentTarget;
          target.setPointerCapture(event.pointerId);
          update(event.clientX);
          const handleMove = (moveEvent: PointerEvent) => update(moveEvent.clientX);
          const handleUp = () => {
            target.releasePointerCapture(event.pointerId);
            target.removeEventListener('pointermove', handleMove);
            target.removeEventListener('pointerup', handleUp);
          };
          target.addEventListener('pointermove', handleMove);
          target.addEventListener('pointerup', handleUp);
        }}
      >
        <div
          className="pointer-events-none absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
          style={{ left: `${hsva.a * 100}%`, background: rgbaToHex(hsvaToRgba(hsva)) }}
        />
      </div>
      <span className="w-8 text-right text-xs text-muted-foreground">
        {Math.round(hsva.a * 100)}%
      </span>
    </div>
  );
}

export type { RgbaColor, SolidValue };
