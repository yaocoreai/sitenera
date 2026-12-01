"use client"

import * as React from "react"
import type { Label as LabelPrimitive } from "radix-ui"
import { Slot } from "radix-ui"
import {
  Controller,
  FormProvider,
  useFormContext,
  useFormState,
  type ControllerProps,
  type FieldPath,
  type FieldValues,
} from "react-hook-form"

import { cn } from "@admin/common/utils/style"
import { useUiMessage, useUiNode } from "@admin/common/i18n"
import { Label } from "@admin/common/ui/label"

const Form = FormProvider

type FormFieldContextValue<
  TFieldValues extends FieldValues = FieldValues,
  TName extends FieldPath<TFieldValues> = FieldPath<TFieldValues>,
> = {
  name: TName
}

const FormFieldContext = React.createContext<FormFieldContextValue>(
  {} as FormFieldContextValue
)

// Callers inject nodes on either side of a control's own label actions.
// Each `FormFieldRenderer` provides its own values, so nested fields do not
// inherit an ancestor field's actions.
const FormFieldActionContext = React.createContext<{
  before: React.ReactNode
  after: React.ReactNode
}>({ before: null, after: null })

function FormFieldActionProvider({
  before,
  after,
  children,
}: Readonly<{
  before: React.ReactNode
  after: React.ReactNode
  children: React.ReactNode
}>) {
  return (
    <FormFieldActionContext.Provider value={{ before: before ?? null, after: after ?? null }}>
      {children}
    </FormFieldActionContext.Provider>
  )
}

const FormField = <
  TFieldValues extends FieldValues = FieldValues,
  TName extends FieldPath<TFieldValues> = FieldPath<TFieldValues>,
>({
  ...props
}: ControllerProps<TFieldValues, TName>) => {
  return (
    <FormFieldContext.Provider value={{ name: props.name }}>
      <Controller {...props} />
    </FormFieldContext.Provider>
  )
}

function FormFieldScope<
  TFieldValues extends FieldValues = FieldValues,
  TName extends FieldPath<TFieldValues> = FieldPath<TFieldValues>,
>({
  name,
  children,
}: {
  name: TName
  children: React.ReactNode
}) {
  return (
    <FormFieldContext.Provider value={{ name }}>
      {children}
    </FormFieldContext.Provider>
  )
}

const useFormField = () => {
  const fieldContext = React.useContext(FormFieldContext)
  const itemContext = React.useContext(FormItemContext)
  const { getFieldState } = useFormContext()
  const formState = useFormState({ name: fieldContext.name })
  const fieldState = getFieldState(fieldContext.name, formState)

  if (!fieldContext) {
    throw new Error("useFormField should be used within <FormField>")
  }

  const { id } = itemContext

  return {
    id,
    name: fieldContext.name,
    formItemId: `${id}-form-item`,
    formDescriptionId: `${id}-form-item-description`,
    formMessageId: `${id}-form-item-message`,
    ...fieldState,
  }
}

type FormItemContextValue = {
  id: string
}

const FormItemContext = React.createContext<FormItemContextValue>(
  {} as FormItemContextValue
)

function FormItem({ className, ...props }: React.ComponentProps<"div">) {
  const id = React.useId()

  return (
    <FormItemContext.Provider value={{ id }}>
      <div
        data-slot="form-item"
        className={cn("grid min-w-0 gap-2", className)}
        {...props}
      />
    </FormItemContext.Provider>
  )
}

function FormLabel(props: React.ComponentProps<typeof FormLabelRow>) {
  const { error, formItemId } = useFormField()
  return <FormLabelRow invalid={!!error} htmlFor={formItemId} {...props} />
}

function FormLabelRow({
  className,
  children,
  trailing,
  invalid,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root> & {
  trailing?: React.ReactNode
  invalid?: boolean
}) {
  const { before, after } = React.useContext(FormFieldActionContext)
  const trailingNode = trailing ? trailing : null

  return (
    <div
      data-slot="form-label-row"
      className={cn("flex min-w-0 items-center gap-1.5", className)}
    >
      <Label
        data-slot="form-label"
        data-error={!!invalid}
        className="min-w-0 flex-1 text-base data-[error=true]:text-destructive"
        {...props}
      >
        {children}
      </Label>
      {before || trailingNode || after ? (
        <div
          data-slot="form-label-actions"
          className="flex shrink-0 items-center gap-1.5"
        >
          {before ? (
            <div data-slot="form-label-before" className="flex items-center gap-1.5">{before}</div>
          ) : null}
          {trailingNode ? (
            <div data-slot="form-label-trailing" className="flex items-center gap-1.5">{trailingNode}</div>
          ) : null}
          {after ? (
            <div data-slot="form-label-after" className="flex items-center gap-1.5">{after}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function FormFieldHeader({
  standalone = false,
  label,
  required,
  description,
  trailing,
  className,
}: Readonly<{
  standalone?: boolean
  label?: React.ReactNode
  required?: boolean
  description?: React.ReactNode
  trailing?: React.ReactNode
  className?: string
}>) {
  const { before, after } = React.useContext(FormFieldActionContext)
  const LabelRow = standalone ? FormLabelRow : FormLabel
  const Description = standalone ? FormDescriptionText : FormDescription
  if (!label && !description && !trailing && !before && !after) return null
  return (
    <div
      data-slot="form-field-header"
      className={cn("grid min-w-0 gap-1", className)}
    >
      {label || trailing || before || after ? (
        <LabelRow trailing={trailing}>
          {useUiNode(label)}
          {required ? <span className="ml-1 text-destructive">*</span> : null}
        </LabelRow>
      ) : null}
      {description ? <Description>{useUiNode(description)}</Description> : null}
    </div>
  )
}

function FormFieldBody({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="form-field-body"
      className={cn("grid min-w-0 gap-2", className)}
      {...props}
    />
  )
}

function FormControl({ ...props }: React.ComponentProps<typeof Slot.Root>) {
  const { error, formItemId, formDescriptionId, formMessageId } = useFormField()

  return (
    <Slot.Root
      data-slot="form-control"
      id={formItemId}
      aria-describedby={
        !error
          ? `${formDescriptionId}`
          : `${formDescriptionId} ${formMessageId}`
      }
      aria-invalid={!!error}
      {...props}
    />
  )
}

function FormDescription(props: React.ComponentProps<"p">) {
  const { formDescriptionId } = useFormField()
  return <FormDescriptionText id={formDescriptionId} {...props} />
}

function FormDescriptionText({ className, children, ...props }: React.ComponentProps<"p">) {

  return (
    <p
      data-slot="form-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    >
      {useUiNode(children)}
    </p>
  )
}

function FormMessage({ className, children, ...props }: React.ComponentProps<"p">) {
  const { error, formMessageId } = useFormField()
  const message = error ? String(error?.message ?? "") : typeof children === "string" ? children : ""
  const text = useUiMessage(message)
  const body = error || typeof children === "string" ? text : children

  if (!body) {
    return null
  }

  return (
    <p
      data-slot="form-message"
      id={formMessageId}
      className={cn("text-sm text-destructive", className)}
      {...props}
    >
      {body}
    </p>
  )
}

export {
  useFormField,
  Form,
  FormItem,
  FormLabel,
  FormFieldHeader,
  FormFieldBody,
  FormControl,
  FormDescription,
  FormMessage,
  FormField,
  FormFieldScope,
  FormFieldActionProvider,
}
