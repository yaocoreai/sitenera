import { defineAppFormRegistration } from "@admin/common/form/registry";
import type { FormControlRegistry } from "@admin/common/form/types";
import type { CmsFormTypeMapper } from "./cms-form-types";
import { cmsBuiltinColumnValues } from "./module-entry-selector/module-entry-selector-columns";
import { builtinCmsFormTypes } from "./setting-fields";

export function builtinCmsType(key: string, names: readonly string[], controls: FormControlRegistry) {
  const mappers: Record<string, CmsFormTypeMapper> = {};
  for (const name of names) {
    const mapper = builtinCmsFormTypes.mappers[name];
    if (!mapper) throw new Error(`App form value type ${name} is not implemented`);
    mappers[name] = mapper;
  }
  return defineAppFormRegistration({
    key,
    controls,
    columnValues: cmsBuiltinColumnValues(names),
    valueTypes: { names, mappers },
  });
}
