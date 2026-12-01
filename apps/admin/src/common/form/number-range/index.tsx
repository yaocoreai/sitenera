import type { FieldValues } from "react-hook-form";
import { useFormContext } from "react-hook-form";

import { getNumberProp, getStringProp } from "@admin/common/form/form-control-utils";
import type {
  FormControlComponentProps,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import {
  FormControl,
  FormField,
  FormFieldBody,
  FormFieldHeader,
  FormItem,
  FormMessage,
} from "@admin/common/ui/form";
import { Input } from "@admin/common/ui/input";
import { t, msg } from "@admin/common/i18n";

export default function FormNumberRangeControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const min = getNumberProp(fieldSchema.props, "min");
  const max = getNumberProp(fieldSchema.props, "max");
  const step = getNumberProp(fieldSchema.props, "step");
  const unit = getStringProp(fieldSchema.props, "unit");
  const minPlaceholder =
    getStringProp(fieldSchema.props, "minPlaceholder") ?? msg("Minimum");
  const maxPlaceholder =
    getStringProp(fieldSchema.props, "maxPlaceholder") ?? "Maximum";

  return (
    <FormField
      control={control}
      name={boundFieldSchema.name}
      render={({ field }) => {
        const value = Array.isArray(field.value) ? field.value : ["", ""];
        const minValue = value[0] ?? "";
        const maxValue = value[1] ?? "";

        const toInputValue = (item: unknown) =>
          item === undefined || item === null ? "" : String(item);

        const parseInput = (raw: string) => {
          if (raw === "") return "";
          const number = Number(raw);
          return Number.isFinite(number) ? number : raw;
        };

        return (
          <FormItem>
            <FormFieldHeader
              label={fieldSchema.label}
              required={fieldSchema.required}
              description={fieldSchema.description}
            />
            <FormFieldBody>
              <FormControl>
                <div className="flex items-center gap-2">
                  <div className="relative flex flex-1 items-center">
                    <Input
                      type="number"
                      min={min}
                      max={max}
                      step={step}
                      disabled={disabled}
                      placeholder={t(minPlaceholder)}
                      className={unit ? "w-full pr-8" : "w-full"}
                      value={toInputValue(minValue)}
                      onChange={(event) => {
                        field.onChange([
                          parseInput(event.target.value),
                          maxValue,
                        ]);
                      }}
                    />
                    {unit ? (
                      <span className="pointer-events-none absolute right-3 text-sm text-muted-foreground">
                        {t(unit)}
                      </span>
                    ) : null}
                  </div>
                  <span className="text-muted-foreground">-</span>
                  <div className="relative flex flex-1 items-center">
                    <Input
                      type="number"
                      min={min}
                      max={max}
                      step={step}
                      disabled={disabled}
                      placeholder={t(maxPlaceholder)}
                      className={unit ? "w-full pr-8" : "w-full"}
                      value={toInputValue(maxValue)}
                      onChange={(event) => {
                        field.onChange([
                          minValue,
                          parseInput(event.target.value),
                        ]);
                      }}
                    />
                    {unit ? (
                      <span className="pointer-events-none absolute right-3 text-sm text-muted-foreground">
                        {t(unit)}
                      </span>
                    ) : null}
                  </div>
                </div>
              </FormControl>
              <FormMessage />
            </FormFieldBody>
          </FormItem>
        );
      }}
    />
  );
}
