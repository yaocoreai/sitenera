import type { ResourcePickerAdapter } from "../agent/picker";
import type { OperationControl, OperationDescriptor, OperationIssue, OperationResult } from "../agent/operations.ts";
import type { ComponentType, ReactNode } from 'react';
import type { AppTableColumnDef } from '@admin/common/table';
import type {
  DefaultValues,
  FieldErrors,
  FieldValues,
  Path,
  Resolver,
  SubmitHandler,
  UseFormReturn,
} from 'react-hook-form';
import type { z } from 'zod';

export const builtinFormControlKeys = [
  'input',
  'password',
  'number',
  'textarea',
  'code',
  'markdown',
  'richtext',
  'tiptap',
  'select',
  'autocomplete',
  'tree-select',
  'cascader',
  'radio',
  'slider',
  'slider-range',
  'number-range',
  'switch',
  'checkbox',
  'upload',
  'date-picker',
  'date-range-picker',
  'datetime-picker',
  'datetime-range-picker',
  'time-picker',
  'time-range-picker',
  'color-picker',
  'tab-group',
  'step-group',
  'tag-group',
  'divider',
  'heading',
  'alert',
  'display',
  'hidden',
  'object',
  'array',
  'tree',
] as const;

export type BuiltinFormFieldType = (typeof builtinFormControlKeys)[number];

export type FormFieldType = BuiltinFormFieldType | (string & {});

export type FormGroupControllerFieldType = Extract<BuiltinFormFieldType, 'tab-group' | 'step-group' | 'tag-group'>;

export type FormValueFieldType = Exclude<FormFieldType, 'divider' | 'heading' | FormGroupControllerFieldType>;

export type FormDisplayFieldType = Extract<BuiltinFormFieldType, 'divider' | 'heading' | 'alert' | 'display'>;

export interface FormFieldOption {
  label: string;
  value: string;
  description?: string;
  disabled?: boolean;
  literal?: boolean;
  children?: FormFieldOption[];
}

export type FormQueryValue = null | boolean | number | string | readonly FormQueryValue[] | { readonly [key: string]: FormQueryValue };

export interface FormQueryValueCodec {
  encode: (value: unknown) => FormQueryValue | undefined;
  decode: (value: FormQueryValue) => unknown;
}

export type FormFieldGroupConfig = string | string[];

export const formConditionOperators = [
  "equals",
  "notEquals",
  "in",
  "notIn",
  "includes",
  "notIncludes",
  "truthy",
  "falsy",
  "empty",
  "notEmpty",
] as const;
export type FormConditionOperator = (typeof formConditionOperators)[number];

export interface FormConditionRule<TValues extends FieldValues = FieldValues> {
  field: Path<TValues>;
  operator?: FormConditionOperator;
  value?: unknown;
}

export interface FormConditionGroup<TValues extends FieldValues = FieldValues> {
  all?: FormVisibilityCondition<TValues>[];
  any?: FormVisibilityCondition<TValues>[];
}

export type FormVisibilityCondition<TValues extends FieldValues = FieldValues> =
  | FormConditionRule<TValues>
  | FormConditionGroup<TValues>;

export type FormActionVariant = 'default' | 'destructive' | 'outline' | 'secondary' | 'ghost' | 'link';

export type FormActionSize = 'default' | 'xs' | 'sm' | 'lg' | 'icon' | 'icon-xs' | 'icon-sm' | 'icon-lg';

export interface FormValidationSuccessResult<TValues extends FieldValues = FieldValues> {
  valid: true;
  values: TValues;
  form: UseFormReturn<TValues>;
}

export interface FormValidationErrorResult<TValues extends FieldValues = FieldValues> {
  valid: false;
  values: TValues;
  errors: FieldErrors<TValues>;
  form: UseFormReturn<TValues>;
}

export type FormValidationResult<TValues extends FieldValues = FieldValues> =
  | FormValidationSuccessResult<TValues>
  | FormValidationErrorResult<TValues>;

export interface AppFormValidationIssue<TValues extends FieldValues = FieldValues> {
  path?: Path<TValues> | 'root';
  message: string;
  type?: string;
}

export interface AppFormValidateContext<TValues extends FieldValues = FieldValues> {
  values: TValues;
  form: UseFormReturn<TValues>;
}

export interface FormActionContext<TValues extends FieldValues = FieldValues> {
  values: TValues;
  form: UseFormReturn<TValues>;
  disabled: boolean;
  submitting: boolean;
  activeGroup?: string;
  setActiveGroup: (value: string) => void;
  validate: () => Promise<FormValidationResult<TValues>>;
  submit: () => Promise<boolean>;
  reset: () => void;
}

export interface AppFormAction<TValues extends FieldValues = FieldValues> {
  key: string;
  label: string;
  type?: 'submit' | 'button' | 'reset';
  group?: FormFieldGroupConfig;
  variant?: FormActionVariant;
  size?: FormActionSize;
  className?: string;
  icon?: ReactNode;
  loadingLabel?: string;
  disabled?: boolean | ((context: FormActionContext<TValues>) => boolean);
  visibleWhen?: FormVisibilityCondition<TValues> | ((values: TValues) => boolean);
  onClick?: (context: FormActionContext<TValues>) => void | Promise<void>;
  content?: ReactNode;
}

export type AppFormLayoutBreakpoint = 'base' | 'sm' | 'md' | 'lg' | 'xl' | '2xl';

export type AppFormGridCount = 1 | 2 | 3 | 4 | 5 | 6;

export type AppFormResponsiveValue<TValue> = Partial<Record<AppFormLayoutBreakpoint, TValue>>;

export type AppFormLayoutMaxWidth = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | 'full';

export type AppFormControlSize = 'default' | 'sm';

export interface AppFormLayout {
  columns?: AppFormGridCount | AppFormResponsiveValue<AppFormGridCount>;
  align?: 'start' | 'center';
  maxWidth?: AppFormLayoutMaxWidth;
  fillRow?: boolean;
}

export interface FormFieldSchemaBase<TValues extends FieldValues = FieldValues> {
  key?: string;
  group?: FormFieldGroupConfig;
  placeholder?: string;
  description?: string;
  required?: boolean;
  disabled?: boolean;
  options?: FormFieldOption[];
  legacyOptions?: FormFieldOption[];
  onSearch?: (query: string) => Promise<FormFieldOption[]>;
  props?: Record<string, unknown>;
  queryValue?: FormQueryValueCodec | false;
  columnSpan?: AppFormGridCount | AppFormResponsiveValue<AppFormGridCount>;
  visibleWhen?: FormVisibilityCondition<TValues> | ((values: TValues) => boolean);
  wrapperClassName?: string;
}

export interface FormValueFieldSchema<TValues extends FieldValues = FieldValues> extends FormFieldSchemaBase<TValues> {
  name: Path<TValues>;
  agentInput?: z.ZodType | false;
  agentHidden?: boolean;
  label: string;
  type: FormValueFieldType;
}

export interface FormGroupControllerFieldSchema<
  TValues extends FieldValues = FieldValues,
> extends FormFieldSchemaBase<TValues> {
  label?: string;
  type: FormGroupControllerFieldType;
  defaultValue?: string;
}

export interface FormDisplayFieldSchema<
  TValues extends FieldValues = FieldValues,
> extends FormFieldSchemaBase<TValues> {
  name?: undefined;
  label?: string;
  type: FormDisplayFieldType | (string & {});
}

export type FormFieldSchema<TValues extends FieldValues = FieldValues> =
  | FormValueFieldSchema<TValues>
  | FormGroupControllerFieldSchema<TValues>
  | FormDisplayFieldSchema<TValues>;

export interface FormControlComponentProps<TValues extends FieldValues = FieldValues> {
  fieldSchema: FormFieldSchema<TValues>;
  disabled?: boolean;
  controls?: FormControlRegistry<TValues>;
}

export type FormObjectValue = Record<string, unknown>;

export type FormObjectSummaryImage =
  | string
  | {
      src: string;
      alt?: string;
    };

export interface FormObjectSummaryValue {
  title?: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  image?: FormObjectSummaryImage;
  /** Fills the summary frame. Used when the thumbnail is a video or poster. */
  media?: ReactNode;
}

export type FormObjectSummary<TValues extends FieldValues = FieldValues> =
  | FormObjectSummaryValue
  | ((value: FormObjectValue, values: TValues) => FormObjectSummaryValue | undefined);

export interface FormObjectControlProps<TValues extends FieldValues = FieldValues> {
  fields: FormFieldSchema<FormObjectValue>[];
  summary?: FormObjectSummary<TValues>;
  columns?: AppFormGridCount | AppFormResponsiveValue<AppFormGridCount>;
}

export type FormArraySummary<TValues extends FieldValues = FieldValues> =
  | FormObjectSummaryValue
  | ((value: FormObjectValue, values: TValues, index: number) => FormObjectSummaryValue | undefined);

export type FormArrayDefaultValue<TValues extends FieldValues = FieldValues> =
  | FormObjectValue
  | ((values: TValues, index: number) => FormObjectValue);

export type FormArrayItemCapability<TValues extends FieldValues = FieldValues> =
  | boolean
  | ((value: FormObjectValue, values: TValues, index: number) => boolean);

export interface FormArrayControlProps<TValues extends FieldValues = FieldValues> {
  fields: FormFieldSchema<FormObjectValue>[];
  summary?: FormArraySummary<TValues>;
  /** Stored entries are not objects. The editor reads `readItem(stored)` and writes `writeItem(item)`. */
  readItem?: (stored: unknown) => FormObjectValue;
  writeItem?: (item: FormObjectValue) => unknown;
  defaultValue?: FormArrayDefaultValue<TValues>;
  columns?: AppFormGridCount | AppFormResponsiveValue<AppFormGridCount>;
  limit?: number;
  sortable?: boolean;
  itemLabel?: string;
  addActionLabel?: string;
  emptyActionLabel?: string;
  emptyStateText?: string;
  addable?: boolean;
  editable?: FormArrayItemCapability<TValues>;
  copyable?: FormArrayItemCapability<TValues>;
  removable?: FormArrayItemCapability<TValues>;
  /** Sheet title and breadcrumb. Receives the live draft so nested editors can show which level is open. */
  summarizeItem?: (value: FormObjectValue, index: number) => { title?: string; breadcrumbLabel?: string; description?: string };
  renderItemAction?: (value: FormObjectValue, index: number, disabled: boolean) => ReactNode;
}

export type FormTreeDefaultValue<TValues extends FieldValues = FieldValues> =
  | FormObjectValue
  | ((values: TValues, parent: FormObjectValue | null, index: number) => FormObjectValue);

export type FormTreeNodeCapability<TValues extends FieldValues = FieldValues> =
  | boolean
  | ((value: FormObjectValue, values: TValues) => boolean);

export interface FormTreeControlProps<TValues extends FieldValues = FieldValues> {
  fields: FormFieldSchema<FormObjectValue>[];
  summary?: FormObjectSummary<TValues>;
  columns?: AppTableColumnDef<FormObjectValue>[];
  defaultValue?: FormTreeDefaultValue<TValues>;
  editorColumns?: AppFormGridCount | AppFormResponsiveValue<AppFormGridCount>;
  idKey?: string;
  maxDepth?: number;
  sortable?: boolean;
  itemLabel?: string;
  addActionLabel?: string;
  addChildActionLabel?: string;
  emptyActionLabel?: string;
  emptyStateText?: string;
  addable?: boolean;
  editable?: FormTreeNodeCapability<TValues>;
  removable?: FormTreeNodeCapability<TValues>;
}

export type FormControlComponent<TValues extends FieldValues = FieldValues> = ComponentType<
  FormControlComponentProps<TValues>
>;

export type FormControlAgentContext = Readonly<{ name: string; values: Readonly<FormObjectValue> }>;

export type FormControlAgentCodec = {
  format: string;
  description: string;
  describe?: (context: FormControlAgentContext) => string;
  read: (value: unknown, context: FormControlAgentContext) => Promise<string>;
} & ({
  input: z.ZodType<string>;
  write: (value: string, current: unknown, context: FormControlAgentContext) => Promise<unknown>;
  writeDependencyKey?: (context: FormControlAgentContext) => string;
} | { input?: never; write?: never; writeDependencyKey?: never });

export type FormAgentValueAdapter = {
  schema: z.ZodType;
  options?: readonly { label: string; value: string | number | boolean }[];
  metadataSchema?: z.ZodType;
  describeNestedSchema?: boolean;
  readArray?: boolean;
  readSelection?: (value: unknown) => string | string[] | undefined;
};

type FormAgentFieldOptions = { options?: readonly FormFieldOption[]; onSearch?: unknown; required?: boolean };

export type FormAgentValueFactory = (
  props: Record<string, unknown> | undefined,
  field?: FormAgentFieldOptions,
) => z.ZodType | FormAgentValueAdapter | false | undefined;

export type FormControlRegistration<TValues extends FieldValues = FieldValues> = {
  component: FormControlComponent<TValues>;
  agent?: ResourcePickerAdapter;
  agentValue?: FormAgentValueFactory;
  agentCodec?: FormControlAgentCodec | ((props: Record<string, unknown> | undefined, field: FormAgentFieldOptions) => FormControlAgentCodec | undefined);
  agentDescription?: string;
};

export type FormControlRegistry<TValues extends FieldValues = FieldValues> = Partial<
  Record<FormFieldType, FormControlComponent<TValues> | FormControlRegistration<TValues>>
>;

export type AppFormValidateHandler<TValues extends FieldValues = FieldValues> = (
  context: AppFormValidateContext<TValues>,
) =>
  | void
  | AppFormValidationIssue<TValues>
  | AppFormValidationIssue<TValues>[]
  | Promise<void | AppFormValidationIssue<TValues> | AppFormValidationIssue<TValues>[]>;

export type AppFormResetHandler<TValues extends FieldValues = FieldValues> = (
  values: TValues,
  form: UseFormReturn<TValues>,
) => void;

export type AppFormAgentConfig<TValues extends FieldValues> = {
  label: string;
  tab?: string;
  issueTab?: (field: string) => string | undefined;
  enabled?: boolean;
  revision?: string;
  validate?: boolean;
  issues?: () => readonly OperationIssue[];
  beforePatch?: () => string | void;
  operation?: OperationDescriptor & {
    run: (values: TValues, control: OperationControl) => Promise<OperationResult>;
  };
};

export interface AppFormProps<TValues extends FieldValues = FieldValues> {
  schema?: z.ZodType<TValues>;
  resolver?: Resolver<TValues>;
  defaultValues: DefaultValues<TValues>;
  fields: FormFieldSchema<TValues>[];
  controls?: FormControlRegistry;
  layout?: AppFormLayout;
  actions?: AppFormAction<TValues>[];
  disabled?: boolean;
  renderFieldActionBefore?: (fieldSchema: FormFieldSchema<TValues>) => ReactNode;
  renderFieldAction?: (fieldSchema: FormFieldSchema<TValues>) => ReactNode;
  agent?: AppFormAgentConfig<TValues>;
  onSubmit?: SubmitHandler<TValues>;
  onSubmitError?: (
    error: unknown,
  ) => AppFormValidationIssue<TValues> | AppFormValidationIssue<TValues>[] | undefined;
  onReset?: AppFormResetHandler<TValues>;
  onValidate?: AppFormValidateHandler<TValues>;
  onValuesChange?: (values: TValues, form: UseFormReturn<TValues>, info?: { name?: string; type?: string }) => void;
  className?: string;
  fieldsClassName?: string;
  actionsClassName?: string;
  /** Row keeps actions on one line. Stack makes each action full width, top to bottom. */
  actionsLayout?: "row" | "stack";
  id?: string;
  /** Compact field chrome. Nested editors inherit this unless they set their own size. */
  size?: AppFormControlSize;
}
