import { useFormContext, type FieldValues } from "react-hook-form";
import { useStoredFieldValue } from "@admin/common/form/form-value-subscription";
import type { FormControlComponentProps, FormValueFieldSchema } from "@admin/common/form/types";
import { t, msg } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { FormControl, FormFieldBody, FormFieldHeader, FormFieldScope, FormItem, FormMessage } from "@admin/common/ui/form";
import { isPoint, pointAreaRatio, type Point } from "../contract/point";
import { center, pointFromOffset } from "./point-area";
import { PointCoordinates } from "./point-coordinates";

export function CmsPointControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const [stored, commit] = useStoredFieldValue(methods, schema.name);
  const point = isPoint(stored) ? stored : undefined;
  const ratio = pointAreaRatio(schema.props?.area);

  function editPoint(next: Point | null) {
    const value: unknown = methods.getValues(schema.name);
    const current = isPoint(value) ? value : undefined;
    if (current?.x === point?.x && current?.y === point?.y) commit(next);
  }

  return (
    <FormFieldScope name={schema.name}>
      <FormItem>
        <FormFieldHeader
          label={schema.label}
          required={schema.required}
          description={schema.description}
        />
        <FormFieldBody className="grid gap-2">
          {ratio !== undefined ? (
            <>
              <FormControl>
                <Button
                  type="button"
                  variant="outline"
                  aria-label={msg("Select a point")}
                  disabled={disabled}
                  className="relative h-auto w-full cursor-crosshair overflow-hidden border-0 bg-muted p-0 ring-1 ring-inset ring-border"
                  style={{ aspectRatio: ratio }}
                  onClick={(event) => {
                    if (event.detail === 0) {
                      if (!point) editPoint(center);
                      return;
                    }
                    const rect = event.currentTarget.getBoundingClientRect();
                    if (rect.width && rect.height) {
                      commit(pointFromOffset(event.clientX - rect.left, event.clientY - rect.top, rect));
                    }
                  }}
                >
                  {point && <span className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-primary" style={{ left: `${point.x}%`, top: `${point.y}%` }} />}
                </Button>
              </FormControl>
              <PointCoordinates
                point={point}
                disabled={disabled}
                onChange={editPoint}
                onClear={schema.required ? undefined : () => editPoint(null)}
              />
            </>
          ) : (
            <p className="text-sm text-destructive">{t("{label} has an invalid point area", { label: schema.label ?? "" })}</p>
          )}
          <FormMessage />
        </FormFieldBody>
      </FormItem>
    </FormFieldScope>
  );
}
