import type { BuiltinFormFieldType } from "@admin/common/form/types";
import type { CmsResourceName } from "../contract/resource-name.ts";

export const cmsResourceControlNames = {
  asset: "cms-asset",
  module: "cms-module",
} as const satisfies Record<CmsResourceName, `cms-${string}`>;

export const cmsLinkControlName = "cms-link" as const;

export const cmsTableControlName = "cms-table" as const;

export const cmsScalarControlNames = {
  text: "input",
  textarea: "textarea",
  number: "number",
  slider: "slider",
  code: "code",
  select: "select",
  switch: "select",
} as const;

export const cmsSwitchControlProps = { valueType: "boolean" } as const;
export const cmsCodeControlProps = { structured: true } as const;

type ScalarControlIsBuiltin = (typeof cmsScalarControlNames)[keyof typeof cmsScalarControlNames] extends BuiltinFormFieldType ? true : never;
const scalarControlIsBuiltin: ScalarControlIsBuiltin = true;
void scalarControlIsBuiltin;
