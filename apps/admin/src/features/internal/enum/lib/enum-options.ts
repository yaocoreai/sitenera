import { useQuery } from "@tanstack/react-query";

import { HttpError } from "@admin/api/http/error";
import type { FormFieldOption } from "@admin/common/form/types";
import { enumApi } from "@admin/api/modules/enum";

async function loadEnumOptions(key: string, rootsOnly: boolean) {
  try {
    return (await enumApi.items({
      key,
      ...(rootsOnly ? { rootsOnly: true } : {}),
    })).items;
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return [];
    throw error;
  }
}

export function useEnumOptions(key: string, options?: Readonly<{ rootsOnly?: boolean }>) {
  const rootsOnly = options?.rootsOnly ?? true;
  return useQuery({
    queryKey: ["admin", "enums", key, rootsOnly],
    queryFn: () => loadEnumOptions(key, rootsOnly),
    select: (items): FormFieldOption[] =>
      items.map((item) => ({
        label: item.label,
        value: item.code,
      })),
    staleTime: 60_000,
  });
}

export function getEnumOptionLabel(
  options: readonly FormFieldOption[],
  value: string,
) {
  const exact = options.find((option) => option.value === value)?.label;
  if (exact) return exact;
  const lower = value.trim().toLowerCase();
  return options.find((option) => option.value.toLowerCase() === lower)?.label ?? value;
}
