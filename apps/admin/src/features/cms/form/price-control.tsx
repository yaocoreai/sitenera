import { useState } from "react";
import type { FieldValues } from "react-hook-form";
import { useFormContext } from "react-hook-form";

import { useStoredFieldValue } from "@admin/common/form/form-value-subscription";
import type {
  FormControlComponentProps,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import {
  FormControl,
  FormFieldBody,
  FormFieldHeader,
  FormFieldScope,
  FormItem,
  FormMessage,
} from "@admin/common/ui/form";
import { Input } from "@admin/common/ui/input";
import {
  formatPriceAmount,
  MAJOR_AMOUNT_PATTERN,
  parsePriceAmount,
  readPriceAmount,
} from "./price";

export function CmsPriceControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const methods = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const [stored, commit] = useStoredFieldValue(methods, schema.name);
  const [draft, setDraft] = useState<string | null>(null);
  const amount = readPriceAmount(stored);
  const display = draft ?? (amount === undefined ? "" : formatPriceAmount(amount));

  return (
    <FormFieldScope name={schema.name}>
      <FormItem>
        <FormFieldHeader
          label={schema.label}
          required={schema.required}
          description={schema.description}
        />
        <FormFieldBody>
          <FormControl>
            <Input
              type="text"
              inputMode="decimal"
              disabled={disabled}
              placeholder={schema.placeholder ?? "0.00"}
              value={display}
              name={String(schema.name)}
              onFocus={() => {
                setDraft(amount === undefined ? "" : formatPriceAmount(amount));
              }}
              onBlur={() => {
                if (draft !== null) {
                  if (draft.trim() === "" || draft === "-" || draft === ".") {
                    commit(undefined);
                  } else {
                    const parsed = parsePriceAmount(draft);
                    if (parsed !== undefined) commit(parsed);
                  }
                }
                setDraft(null);
                void methods.trigger(schema.name);
              }}
              onChange={(event) => {
                const next = event.target.value.trim();
                if (next !== "" && !MAJOR_AMOUNT_PATTERN.test(next)) return;
                setDraft(next);
                if (next === "" || next === "-" || next === ".") {
                  commit(undefined);
                  return;
                }
                const parsed = parsePriceAmount(next);
                if (parsed !== undefined) commit(parsed);
              }}
            />
          </FormControl>
          <FormMessage />
        </FormFieldBody>
      </FormItem>
    </FormFieldScope>
  );
}
