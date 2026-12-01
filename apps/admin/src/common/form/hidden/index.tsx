import type { FieldValues } from "react-hook-form";
import { useFormContext } from "react-hook-form";

import type {
  FormControlComponentProps,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import { FormField } from "@admin/common/ui/form";

export default function FormHiddenControl<TValues extends FieldValues>({
  fieldSchema,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;

  return (
    <FormField
      control={control}
      name={boundFieldSchema.name}
      render={({ field }) => (
        <input
          type="hidden"
          name={field.name}
          ref={field.ref}
          value={field.value == null ? "" : String(field.value)}
          onChange={field.onChange}
          onBlur={field.onBlur}
        />
      )}
    />
  );
}
