import { t, msg } from "@admin/common/i18n";
import * as React from 'react';
import { Paintbrush, X } from 'lucide-react';

import {
  DEFAULT_GRADIENT_PRESETS,
  DEFAULT_SOLID_PRESETS,
  checkerboardBackground,
  colorValueToGradient,
  colorValueToSolid,
  parseColorValue,
  serializeColorValue,
  colorValueBackground,
  isBalancedLinearGradientCss,
  type ColorValue,
  type LinearGradientValue,
  type SolidValue,
} from '@admin/common/color';
import { Button } from '@admin/common/ui/button';
import { NestedIconAction } from '@admin/common/ui/nested-icon-action';
import { GradientColorPicker } from '@admin/common/ui/gradient-color-picker';
import { Input } from '@admin/common/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@admin/common/ui/popover';
import { SolidColorPicker, SOLID_COLOR_PICKER_WIDTH_CLASS } from '@admin/common/ui/solid-color-picker';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@admin/common/ui/tabs';
import { cn } from '@admin/common/utils/style';

export interface ColorPickerProps {
  value?: string;
  onChange?: (value: string) => void;
  className?: string;
  placeholder?: string;
  solids?: string[];
  gradients?: string[];
  /** When `"solid"`, hide gradient mode. CMS color fields default to `"all"`. */
  modes?: "solid" | "all";
}

export function ColorPicker({
  value = '',
  onChange,
  className,
  placeholder = msg('Select color'),
  solids = DEFAULT_SOLID_PRESETS,
  gradients = DEFAULT_GRADIENT_PRESETS,
  modes = "all",
}: ColorPickerProps) {
  const solidOnly = modes === "solid";
  // Keep a structured draft so gradient stop ids survive CSS serialize → parent → parse round-trips.
  const [draft, setDraft] = React.useState<ColorValue | null>(() => parseColorValue(value));
  const [syncedCss, setSyncedCss] = React.useState(value);
  const [emittedCss, setEmittedCss] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<'solid' | 'gradient'>(
    !solidOnly && draft?.kind === 'gradient' ? 'gradient' : 'solid',
  );
  const [editingGradientColor, setEditingGradientColor] = React.useState(false);

  if (value !== syncedCss) {
    setSyncedCss(value);
    if (value !== emittedCss) {
      const external = parseColorValue(value);
      setDraft(external);
      setTab(!solidOnly && external?.kind === 'gradient' ? 'gradient' : 'solid');
      setEditingGradientColor(false);
    }
  }

  const solidValue = colorValueToSolid(draft);
  const gradientValue = colorValueToGradient(draft);

  const emit = (next: ColorValue) => {
    const css = serializeColorValue(next);
    setDraft(next);
    setEmittedCss(css);
    setSyncedCss(css);
    onChange?.(css);
  };

  const handleTabChange = (nextTab: 'solid' | 'gradient') => {
    if (solidOnly && nextTab === 'gradient') return;
    setTab(nextTab);
    setEditingGradientColor(false);
    if (nextTab === 'solid') {
      emit(
        solidValue === 'transparent'
          ? { kind: 'transparent' }
          : { kind: 'solid', color: solidValue },
      );
      return;
    }
    emit({ kind: 'gradient', gradient: colorValueToGradient(draft) });
  };

  const previewBackground = (() => {
    if (!value) return undefined;
    return draft ? colorValueBackground(draft) : value;
  })();

  const solidPicker = (
    <div className={SOLID_COLOR_PICKER_WIDTH_CLASS}>
      <SolidColorPicker
        value={solidValue}
        presets={solids}
        allowTransparent={!solidOnly}
        onChange={(next: SolidValue) => {
          emit(
            next === 'transparent'
              ? { kind: 'transparent' }
              : { kind: 'solid', color: next },
          );
        }}
      />
    </div>
  );

  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) setEditingGradientColor(false);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className={cn(
            'w-full justify-start px-3 text-left font-normal max-w-full overflow-hidden',
            !value && 'text-muted-foreground',
            className,
          )}
        >
          <div className="flex w-full items-center gap-2 overflow-hidden">
            {value ? (
              <div
                className="h-4 w-4 shrink-0 rounded-sm border border-border"
                style={{ background: previewBackground }}
              />
            ) : (
              <Paintbrush className="h-4 w-4 shrink-0" />
            )}
            <div className="flex-1 truncate">{value || t(placeholder)}</div>
            {value ? (
              <NestedIconAction
                label={t("Clear color")}
                className="ml-auto"
                onAction={() => {
                  setDraft(null);
                  setEmittedCss('');
                  setSyncedCss('');
                  onChange?.('');
                }}
              >
                <X className="size-4 text-muted-foreground hover:text-foreground" />
              </NestedIconAction>
            ) : null}
          </div>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-3" align="start">
        {solidOnly ? (
          solidPicker
        ) : (
          <Tabs
            value={tab}
            onValueChange={(next) => handleTabChange(next as 'solid' | 'gradient')}
            className="w-full"
          >
            <TabsList className="mb-2 w-full">
              <TabsTrigger className="flex-1" value="solid">
                {t("Solid")}</TabsTrigger>
              <TabsTrigger className="flex-1" value="gradient">
                {t("Gradient")}</TabsTrigger>
            </TabsList>

            <TabsContent value="solid" className="mt-0 flex flex-col gap-3">
              {solidPicker}
            </TabsContent>

            <TabsContent value="gradient" className="mt-0 flex flex-col gap-3">
              <div className={SOLID_COLOR_PICKER_WIDTH_CLASS}>
                <GradientColorPicker
                  value={gradientValue}
                  presets={gradients}
                  editingColor={editingGradientColor}
                  onColorEditingChange={setEditingGradientColor}
                  onChange={(gradient: LinearGradientValue) => {
                    emit({ kind: 'gradient', gradient });
                  }}
                />
              </div>

              {!editingGradientColor ? (
                <CssValueInput
                  value={value}
                  preview={previewBackground}
                  placeholder="linear-gradient(...)"
                  onCommit={(next) => {
                    const parsed = parseColorValue(next);
                    if (parsed && parsed.kind !== 'raw') {
                      emit(parsed);
                      return;
                    }
                    if (parsed?.kind === 'raw' && isBalancedLinearGradientCss(next)) {
                      setDraft(parsed);
                      setEmittedCss(next);
                      setSyncedCss(next);
                      onChange?.(next);
                    }
                  }}
                />
              ) : null}
            </TabsContent>
          </Tabs>
        )}
      </PopoverContent>
    </Popover>
  );
}

function CssValueInput({
  value,
  preview,
  placeholder,
  onCommit,
}: {
  value: string;
  preview?: string;
  placeholder: string;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = React.useState(value);
  const [prevValue, setPrevValue] = React.useState(value);

  if (value !== prevValue) {
    setPrevValue(value);
    setDraft(value);
  }

  return (
    <div className="flex items-center gap-2">
      <div
        className="h-8 w-10 shrink-0 rounded-md border border-input shadow-xs"
        style={{
          background: preview
            ? `${preview}, ${checkerboardBackground()}`
            : checkerboardBackground(),
        }}
      />
      <Input
        value={draft}
        placeholder={placeholder}
        className="h-8 min-w-0 flex-1 font-mono text-xs"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== value) onCommit(draft.trim());
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          if (draft !== value) onCommit(draft.trim());
        }}
      />
    </div>
  );
}

