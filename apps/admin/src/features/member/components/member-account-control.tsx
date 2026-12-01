import { useState } from "react";
import type { FieldValues } from "react-hook-form";
import { useFormContext } from "react-hook-form";
import { X } from "lucide-react";

import type { FormControlComponentProps, FormValueFieldSchema } from "@admin/common/form/types";
import { Button } from "@admin/common/ui/button";
import { FormControl, FormField, FormFieldBody, FormFieldHeader, FormItem, FormMessage } from "@admin/common/ui/form";
import { cn } from "@admin/common/utils/style";
import { MemberAccountSelectorSheet, type MemberAccountSelection } from "./member-account-selector-sheet";
import { t } from "@admin/common/i18n";


function asSelection(value: unknown): MemberAccountSelection | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<MemberAccountSelection>;
  if (!row.id || !row.name) return null;
  return { id: row.id, name: row.name, account: row.account ?? "", email: row.email ?? null };
}

export function MemberAccountControl<TValues extends FieldValues>({
  fieldSchema,
  disabled,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const [open, setOpen] = useState(false);
  return (
    <FormField
      control={control}
      name={schema.name}
      render={({ field }) => {
        const selected = asSelection(field.value);
        return (
          <FormItem>
            <FormFieldHeader label={schema.label} required={fieldSchema.required === true} description={fieldSchema.description} />
            <FormFieldBody>
              <FormControl>
                <Button
                  type="button"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => setOpen(true)}
                  className={cn(
                    "h-auto min-h-9 w-full justify-between px-3 py-1 font-normal hover:bg-background",
                    selected ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  <span className="min-w-0 truncate text-left">
                    {selected ? selected.name : schema.placeholder ?? t("Select a member")}
                  </span>
                  {selected ? (
                    <span
                      role="button"
                      tabIndex={0}
                      className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
                      onClick={(event) => {
                        event.stopPropagation();
                        field.onChange(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" && event.key !== " ") return;
                        event.preventDefault();
                        event.stopPropagation();
                        field.onChange(null);
                      }}
                    >
                      <X className="size-4" />
                    </span>
                  ) : null}
                </Button>
              </FormControl>
              {selected?.account ? (
                <p className="truncate font-mono text-xs text-muted-foreground">{selected.account}</p>
              ) : null}
              <FormMessage />
            </FormFieldBody>
            {open ? (
              <MemberAccountSelectorSheet
                open
                selectedId={selected?.id}
                onOpenChange={(next) => {
                  setOpen(next);
                  if (!next) field.onBlur();
                }}
                onSelect={(account) => field.onChange(account)}
              />
            ) : null}
          </FormItem>
        );
      }}
    />
  );
}
