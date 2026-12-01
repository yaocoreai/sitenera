import { FormControlPickerContext } from "../agent/picker";
import { createElement, memo, type ReactNode } from "react";
import type { FieldValues } from "react-hook-form";

import {
  joinBindingPath,
  useBindingPathPrefix,
  useFormFieldActionFactories,
  type FormFieldActionFactory,
} from "@admin/common/form/field-chrome-context";
import { getFormControlComponent } from "@admin/common/form/form-control-registry";
import { getFieldSpanStyle } from "@admin/common/form/form-control-utils";
import type {
  AppFormLayout,
  FormControlRegistry,
  FormFieldSchema,
} from "@admin/common/form/types";
import { FormFieldActionProvider } from "@admin/common/ui/form";
import { cn } from "@admin/common/utils/style";

type FormFieldRendererProps<TValues extends FieldValues> = {
  fieldSchema: FormFieldSchema<TValues>;
  controls: FormControlRegistry<TValues>;
  layout?: AppFormLayout;
  disabled?: boolean;
};

function resolveFieldAction(
  factory: FormFieldActionFactory | null,
  fieldSchema: FormFieldSchema<FieldValues>,
  bindingPathPrefix: string | null,
): ReactNode {
  if (!factory) return null;
  if (!("name" in fieldSchema) || typeof fieldSchema.name !== "string") {
    return factory(fieldSchema);
  }
  const bindingName = joinBindingPath(bindingPathPrefix, fieldSchema.name);
  return bindingName === fieldSchema.name
    ? factory(fieldSchema)
    : factory({
        ...fieldSchema,
        name: bindingName,
      });
}

function FieldRenderer<TValues extends FieldValues>({
  fieldSchema,
  controls,
  layout,
  disabled = false,
}: FormFieldRendererProps<TValues>) {
  const { before, after } = useFormFieldActionFactories();
  const bindingPathPrefix = useBindingPathPrefix();
  const definition = getFormControlComponent(fieldSchema.type, controls);
  const wrapped = typeof definition === "object" && "component" in definition;
  const control = createElement(wrapped ? definition.component : definition, {
    fieldSchema,
    disabled: disabled || fieldSchema.disabled,
    controls,
  });

  if (fieldSchema.type === "hidden") {
    return <div className="hidden">{control}</div>;
  }

  const schema = fieldSchema as FormFieldSchema<FieldValues>;
  const path = "name" in fieldSchema && fieldSchema.name ? joinBindingPath(bindingPathPrefix, fieldSchema.name) : null;
  const agent = wrapped && !disabled && !fieldSchema.disabled &&
    !("agentHidden" in fieldSchema && fieldSchema.agentHidden) &&
    !("agentInput" in fieldSchema && fieldSchema.agentInput === false) &&
    !fieldSchema.props?.readOnly && fieldSchema.props?.mode !== "readonly"
    ? definition.agent?.bind(path) ?? null : null;
  return (
    <FormFieldActionProvider
      before={resolveFieldAction(before, schema, bindingPathPrefix)}
      after={resolveFieldAction(after, schema, bindingPathPrefix)}
    >
      <div
        className={cn(
          "min-w-0 col-span-[var(--app-form-field-span)]",
          "sm:col-span-[var(--app-form-field-span-sm,var(--app-form-field-span))]",
          "md:col-span-[var(--app-form-field-span-md,var(--app-form-field-span-sm,var(--app-form-field-span)))]",
          "lg:col-span-[var(--app-form-field-span-lg,var(--app-form-field-span-md,var(--app-form-field-span-sm,var(--app-form-field-span))))]",
          "xl:col-span-[var(--app-form-field-span-xl,var(--app-form-field-span-lg,var(--app-form-field-span-md,var(--app-form-field-span-sm,var(--app-form-field-span)))))]",
          "2xl:col-span-[var(--app-form-field-span-2xl,var(--app-form-field-span-xl,var(--app-form-field-span-lg,var(--app-form-field-span-md,var(--app-form-field-span-sm,var(--app-form-field-span))))))]",
          fieldSchema.wrapperClassName,
        )}
        style={getFieldSpanStyle(fieldSchema.columnSpan, layout)}
      >
        <FormControlPickerContext.Provider value={agent}>{control}</FormControlPickerContext.Provider>
      </div>
    </FormFieldActionProvider>
  );
}

export const FormFieldRenderer = memo(FieldRenderer) as typeof FieldRenderer;
