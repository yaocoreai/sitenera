import FormCodeControl from "@admin/common/form/code";
import type {
  FormControlComponentProps,
  FormFieldSchema,
  FormValueFieldSchema,
} from "@admin/common/form/types";
import { ManifestJsonActions } from "./manifest-json-actions";
import {
  type ManifestFormValues,
  type ManifestSiteRow,
} from "../lib/manifest";

export function ManifestContentActions({
  fieldSchema,
  disabled = false,
}: {
  fieldSchema: FormFieldSchema<ManifestFormValues>;
  disabled?: boolean;
}) {
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<ManifestFormValues>;
  const site = fieldSchema.props?.site as ManifestSiteRow;

  return (
    <ManifestJsonActions
      disabled={disabled}
      siteId={site.id}
      fieldName={boundFieldSchema.name}
    />
  );
}

export function ManifestContentControl({
  fieldSchema,
  disabled = false,
}: FormControlComponentProps<ManifestFormValues>) {
  const boundFieldSchema = fieldSchema as FormValueFieldSchema<ManifestFormValues>;

  return (
    <FormCodeControl<ManifestFormValues>
      fieldSchema={{
        ...boundFieldSchema,
        type: "code",
        props: {
          ...boundFieldSchema.props,
          language: "json",
          minHeight: 480,
          tabSize: 2,
          wordWrap: true,
          expandable: false,
        },
      }}
      disabled={disabled}
    />
  );
}
