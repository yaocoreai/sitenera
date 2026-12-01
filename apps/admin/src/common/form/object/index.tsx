import type { FieldValues } from "react-hook-form";
import { useFormContext } from "react-hook-form";
import { SquarePen } from "lucide-react";
import { useCompositeAgentControl } from "@admin/common/form/composite-agent";

import {
  useOptionalCompositeHost,
  type CompositeFrameSummary,
  type CompositeHostApi,
} from "@admin/common/form/composite-host-context";
import {
  joinBindingPath,
  useBindingPathPrefix,
} from "@admin/common/form/field-chrome-context";
import { ObjectFieldsEditor } from "@admin/common/form/object/object-fields-editor";
import { readFormPath } from "@admin/common/form/form-path";
import { useFormDraftSource, type FormDraftSource } from "@admin/common/form/form-draft-source";
import { useStoredFieldValue } from "@admin/common/form/form-value-subscription";
import { isFormObjectValue, normalizeFormObjectValue, objectEditorFrameTitle, sameFormObjectSummary } from "@admin/common/form/object/object-control-utils";
import { ObjectSummaryMedia, SummaryLine } from "@admin/common/form/object/object-summary-media";
import type {
  AppFormGridCount,
  AppFormResponsiveValue,
  FormControlComponentProps,
  FormControlRegistry,
  FormObjectControlProps,
  FormObjectSummaryValue,
  FormObjectValue,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import { Button } from "@admin/common/ui/button";
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@admin/common/ui/card";
import {
  FormFieldBody,
  FormFieldHeader,
  FormFieldScope,
  FormItem,
  FormMessage,
} from "@admin/common/ui/form";
import { t, useUiText } from "@admin/common/i18n";
import { cn } from "@admin/common/utils/style";


function resolveSummary<TValues extends FieldValues>(
  props: FormObjectControlProps<TValues>,
  value: FormObjectValue,
  values: TValues,
  fallbackTitle: string,
): FormObjectSummaryValue {
  const summary =
    typeof props.summary === "function"
      ? props.summary(value, values)
      : props.summary;

  return summary ?? { title: fallbackTitle };
}

export function openObjectEditor({
  host,
  title,
  description,
  value,
  source,
  fields,
  columns,
  controls,
  disabled,
  onLiveChange,
  bindingPathPrefix,
  summarize,
}: {
  host: CompositeHostApi;
  title: string;
  description?: string;
  value: FormObjectValue;
  source: FormDraftSource<FormObjectValue | undefined>;
  fields: FormObjectControlProps["fields"];
  columns?: AppFormGridCount | AppFormResponsiveValue<AppFormGridCount>;
  controls?: FormControlRegistry<FormObjectValue>;
  disabled?: boolean;
  onLiveChange: (value: FormObjectValue, changedName?: string) => void;
  bindingPathPrefix?: string;
  summarize?: (value: FormObjectValue) => CompositeFrameSummary;
}) {
  const frame = {
    title,
    description,
    breadcrumbLabel: title,
    summarize: summarize
      ? (draft: unknown) => summarize(normalizeFormObjectValue(draft))
      : undefined,
    value,
    disabled,
    onLiveChange: (next: unknown, changedName?: string) => onLiveChange(normalizeFormObjectValue(next), changedName),
    render: ({
      value: draft,
      onChange,
      disabled: frameDisabled,
    }: {
      value: unknown;
      onChange: (value: unknown, changedName?: string) => void;
      disabled?: boolean;
    }) => (
      <ObjectFieldsEditor
        value={normalizeFormObjectValue(draft)}
        source={source}
        fields={fields ?? []}
        columns={columns}
        controls={controls}
        disabled={frameDisabled}
        bindingPathPrefix={bindingPathPrefix}
        onChange={(next, changedName) => onChange(next, changedName)}
      />
    ),
  };
  if (host.isOpen) host.push(frame);
  else host.openRoot(frame);
}

export default function FormObjectControl<TValues extends FieldValues>({
  fieldSchema,
  disabled = false,
  controls,
}: FormControlComponentProps<TValues>) {
  const uiText = useUiText();
  const methods = useFormContext<TValues>();
  const { getValues } = methods;
  const host = useOptionalCompositeHost();
  const parentBindingPath = useBindingPathPrefix();
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<TValues>;
  const props = (fieldSchema.props ??
    {}) as unknown as FormObjectControlProps<TValues>;
  const bindingPath = joinBindingPath(
    parentBindingPath,
    String(boundFieldSchema.name),
  );
  const [storedValue, commit] = useStoredFieldValue(methods, boundFieldSchema.name);
  const source = useFormDraftSource(methods, boundFieldSchema, disabled);
  const currentValue = normalizeFormObjectValue(storedValue);
  const summary = resolveSummary(
    props,
    currentValue,
    getValues(),
    boundFieldSchema.label,
  );
  const openEditor = () => {
    if (!host) return false;
    const opening = source.read();
    const latest = normalizeFormObjectValue(opening);
    let hadObject = isFormObjectValue(opening);
    let cleared = false;
    const readCurrentValue = () => {
      if (cleared) return undefined;
      const current = source.read();
      if (isFormObjectValue(current)) {
        hadObject = true;
        return current;
      }
      cleared = hadObject;
      return cleared ? undefined : {};
    };
    const write = (value: FormObjectValue, changedName?: string) => {
      hadObject = true;
      if (!changedName) {
        commit(value);
        return;
      }
      const previous = normalizeFormObjectValue(getValues(boundFieldSchema.name));
      const refresh = !sameFormObjectSummary(
        resolveSummary(props, previous, getValues(), boundFieldSchema.label),
        resolveSummary(props, value, getValues(), boundFieldSchema.label),
      );
      commit(value, { path: changedName, value: readFormPath(value, changedName), refresh });
    };
    const titleOf = (draft: FormObjectValue) => objectEditorFrameTitle(
      resolveSummary(props, draft, getValues(), boundFieldSchema.label).title,
      boundFieldSchema.label,
    );
    const openedTitle = titleOf(latest);
    openObjectEditor({
      host,
      title: typeof openedTitle.title === "string" ? openedTitle.title : openedTitle.breadcrumbLabel,
      description: boundFieldSchema.description,
      summarize: (draft) => titleOf(draft),
      value: latest,
      source: { ...source, read: readCurrentValue },
      fields: props.fields,
      columns: props.columns,
      controls: controls as FormControlRegistry<FormObjectValue> | undefined,
      disabled,
      bindingPathPrefix: bindingPath,
      onLiveChange: write,
    });
    return true;
  };
  useCompositeAgentControl(boundFieldSchema.name, { open: openEditor }, !disabled && Boolean(host));

  return (
    <FormFieldScope name={boundFieldSchema.name}>
      <FormItem>
        <FormFieldHeader
          label={boundFieldSchema.label}
          required={fieldSchema.required}
          description={fieldSchema.description}
        />
        <FormFieldBody>
          <Card
            className={cn("gap-0 select-none rounded-lg py-0", !disabled && host && "cursor-pointer")}
            onDoubleClick={!disabled && host ? openEditor : undefined}
          >
            <CardHeader
              className="items-center px-2.5 py-2"
              style={{ gridTemplateRows: "auto", rowGap: 0 }}
            >
              <div className="flex min-w-0 self-center items-center gap-2">
                <ObjectSummaryMedia
                  image={summary.image}
                  icon={summary.icon}
                  media={summary.media}
                  fallbackAlt={boundFieldSchema.label}
                />
                <div className="min-w-0">
                  {summary.title ? (
                    <CardTitle className="min-w-0 text-sm">
                      <SummaryLine className="truncate">{summary.title}</SummaryLine>
                    </CardTitle>
                  ) : null}
                  {summary.description ? (
                    <CardDescription className="min-w-0 text-xs">
                      <SummaryLine className="truncate">{summary.description}</SummaryLine>
                    </CardDescription>
                  ) : null}
                </div>
              </div>
              <CardAction
                className="row-span-1 flex self-center gap-2"
                onDoubleClick={(event) => event.stopPropagation()}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={disabled || !host}
                  aria-label={t("Edit {label}", { label: uiText(boundFieldSchema.label) })}
                  onClick={openEditor}
                >
                  <SquarePen />
                </Button>
              </CardAction>
            </CardHeader>
          </Card>
          <FormMessage />
        </FormFieldBody>
      </FormItem>
    </FormFieldScope>
  );
}
