import type { ChangeEvent, ReactNode } from "react";
import type { FieldValues } from "react-hook-form";
import { useFormContext } from "react-hook-form";

import {
  getBooleanProp,
  getStringProp,
} from "@admin/common/form/form-control-utils";
import type {
  FormControlComponentProps,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import { t } from "@admin/common/i18n";
import {
  FormControl,
  FormFieldBody,
  FormFieldHeader,
  FormFieldScope,
  FormItem,
  FormMessage,
} from "@admin/common/ui/form";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@admin/common/ui/input-group";
import { Input } from "@admin/common/ui/input";

export default function FormInputControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<TValues>) {
  const { register } = useFormContext<TValues>();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const inputType = getStringProp(fieldSchema.props, "inputType") ?? "text";
  const autoComplete = getStringProp(fieldSchema.props, "autoComplete");
  const readOnly = getBooleanProp(fieldSchema.props, "readOnly") ?? false;

  // Support prefixes, suffixes, and icons.
  const prefix = fieldSchema.props?.prefix as ReactNode;
  const suffix = fieldSchema.props?.suffix as ReactNode;
  const startIcon = fieldSchema.props?.startIcon as ReactNode;
  const endIcon = fieldSchema.props?.endIcon as ReactNode;

  const hasAddon = !!(prefix || suffix || startIcon || endIcon);
  const field = register(boundFieldSchema.name);
  const placeholder = fieldSchema.placeholder ? t(fieldSchema.placeholder) : undefined;
  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    const filterPattern = fieldSchema.props?.filterPattern;
    if (filterPattern) {
      const regex = typeof filterPattern === "string" ? new RegExp(filterPattern, "g") : (filterPattern as RegExp);
      event.target.value = event.target.value.replace(regex, "");
    }
    void field.onChange(event);
  };

  return (
    <FormFieldScope name={boundFieldSchema.name}>
      <FormItem>
        <FormFieldHeader
          label={fieldSchema.label}
          required={fieldSchema.required}
          description={fieldSchema.description}
        />
        <FormFieldBody>
          <FormControl>
            {hasAddon ? (
              <InputGroup data-disabled={disabled}>
                {startIcon && (
                  <InputGroupAddon align="inline-start" className="pr-0">
                    {startIcon}
                  </InputGroupAddon>
                )}
                {prefix && (
                  <InputGroupAddon align="inline-start">
                    <InputGroupText>{prefix}</InputGroupText>
                  </InputGroupAddon>
                )}
                <InputGroupInput
                  {...field}
                  type={inputType}
                  placeholder={placeholder}
                  disabled={disabled}
                  readOnly={readOnly}
                  autoComplete={autoComplete}
                  onChange={onChange}
                />
                {suffix && (
                  <InputGroupAddon align="inline-end">
                    <InputGroupText>{suffix}</InputGroupText>
                  </InputGroupAddon>
                )}
                {endIcon && (
                  <InputGroupAddon align="inline-end" className="pl-0">
                    {endIcon}
                  </InputGroupAddon>
                )}
              </InputGroup>
            ) : (
              <Input
                {...field}
                type={inputType}
                placeholder={placeholder}
                disabled={disabled}
                readOnly={readOnly}
                autoComplete={autoComplete}
                onChange={onChange}
              />
            )}
          </FormControl>
          <FormMessage />
        </FormFieldBody>
      </FormItem>
    </FormFieldScope>
  );
}
