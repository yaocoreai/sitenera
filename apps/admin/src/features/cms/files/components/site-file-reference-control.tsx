import { useState } from "react";
import type { FieldValues } from "react-hook-form";
import { useFormContext, useWatch } from "react-hook-form";
import { useResolvedIds } from "@admin/common/query/resolve-cached";
import { cmsApi } from "@admin/api/modules/cms";
import { t, useUiText } from "@admin/common/i18n";
import type { FormControlComponentProps, FormValueFieldSchema } from "@admin/common/form/types";
import { FormField, FormItem } from "@admin/common/ui/form";
import { useCmsFormSiteId } from "../../form/resource-context";
import { CmsSelectTrigger } from "../../form/select-trigger";

import { parseSiteFileSelectorRows, siteFileIsServed, type SiteFileSelectorRow } from "../lib/site-file-selection";
import { SiteFileSelectorSheet } from "./site-file-selector-sheet";

function fileIdOf(value: unknown) {
  return typeof value === "string" ? value : "";
}

function scopedDomainId(props: Record<string, unknown>) {
  return typeof props.domainId === "string" && props.domainId ? props.domainId : undefined;
}

export function SiteFileReferenceControl<TValues extends FieldValues>({
  fieldSchema,
  disabled,
}: FormControlComponentProps<TValues>) {
  const { control } = useFormContext<TValues>();
  const schema = fieldSchema as FormValueFieldSchema<TValues>;
  const props = fieldSchema.props ?? {};
  const contextSiteId = useCmsFormSiteId();
  const siteId = typeof props.siteId === "string" && props.siteId ? props.siteId : contextSiteId;
  const domainId = scopedDomainId(props);
  const indexNowKey = props.indexNowKey === true;
  const [open, setOpen] = useState(false);
  const fileId = fileIdOf(useWatch({ control, name: schema.name }));
  const resolved = useResolvedIds({
    scope: ["cms-file", siteId],
    ids: fileId ? [fileId] : [],
    enabled: Boolean(siteId && fileId),
    load: async (ids) => parseSiteFileSelectorRows(await cmsApi.file.resolve({ siteId, ids })),
    idOf: (row) => row.id,
  });
  const files = resolved.data ?? [];
  return (
    <FormField
      control={control}
      name={schema.name}
      render={({ field }) => (
        <SiteFileFieldContent
          fileId={fileIdOf(field.value)}
          files={files}
          domainId={domainId}
          loading={resolved.isLoading}
          siteId={siteId}
          indexNowKey={indexNowKey}
          open={open}
          disabled={Boolean(disabled)}
          label={schema.label}
          description={fieldSchema.description}
          required={schema.required}
          placeholder={schema.placeholder}
          onOpen={() => setOpen(true)}
          onClose={() => {
            setOpen(false);
            field.onBlur();
          }}
          onChange={(value) => field.onChange(value)}
        />
      )}
    />
  );
}

function SiteFileFieldContent({
  fileId,
  files,
  domainId,
  loading,
  siteId,
  indexNowKey,
  open,
  disabled,
  label,
  description,
  required,
  placeholder,
  onOpen,
  onClose,
  onChange,
}: {
  fileId: string;
  files: readonly SiteFileSelectorRow[];
  domainId?: string;
  loading: boolean;
  siteId: string;
  indexNowKey: boolean;
  open: boolean;
  disabled: boolean;
  label: string;
  description?: string;
  required?: boolean;
  placeholder?: string;
  onOpen: () => void;
  onClose: () => void;
  onChange: (value: string) => void;
}) {
  const uiText = useUiText();
  const chosen = fileId ? files.find((file) => file.id === fileId) : undefined;
  const served = chosen ? siteFileIsServed(chosen, { ...(domainId ? { domainId } : {}), indexNowKey }) : false;
  const title = !fileId
    ? ""
    : chosen?.path ?? (loading ? t("Resolving…") : t("Unavailable"));
  const canOpen = Boolean(siteId) && !disabled;
  return (
    <FormItem>
      <CmsSelectTrigger
        items={fileId ? [{ key: fileId, title }] : []}
        fieldLabel={label}
        fieldDescription={description}
        required={required}
        multiple={false}
        disabled={!canOpen}
        placeholder={placeholder ? uiText(placeholder) : t("Select a site file")}
        onOpen={() => {
          if (canOpen) onOpen();
        }}
        onRemove={() => onChange("")}
        onClear={() => onChange("")}
      />
            {fileId && chosen && !served && !loading ? (
              <p className="text-sm text-muted-foreground">
                {indexNowKey
                  ? t("The selected file is not an IndexNow key served on this domain.")
                  : t("This domain does not serve the selected file.")}
              </p>
            ) : null}
      {open && siteId ? (
        <SiteFileSelectorSheet
          open
          siteId={siteId}
          selectedId={fileId || undefined}
          onOpenChange={(next) => {
            if (!next) onClose();
          }}
          onSelect={(file) => onChange(file.id)}
        />
      ) : null}
    </FormItem>
  );
}
