import type { FormFieldOption } from "../types.ts";

export function selectableCascaderPaths(
  options: readonly FormFieldOption[],
  parent: readonly FormFieldOption[] = [],
): FormFieldOption[][] {
  return options.flatMap((option) => {
    if (option.disabled) return [];
    const path = [...parent, option];
    return option.children?.length ? selectableCascaderPaths(option.children, path) : [path];
  });
}
