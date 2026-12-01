import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { cmsApi } from "@admin/api/modules/cms";

export function useSettingBindValidation(expression: string, enabled: boolean) {
  const [pending, setPending] = useState("");
  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => setPending(expression), 300);
    return () => clearTimeout(timer);
  }, [expression, enabled]);
  const current = enabled && expression.length > 0 && pending === expression;
  const validation = useQuery({
    queryKey: ["cms", "theme", "binding-validation", pending],
    queryFn: () => cmsApi.theme.validateBinding(pending),
    enabled: current,
    retry: false,
  });
  const error = current && validation.isSuccess ? validation.data.error : undefined;
  return {
    valid: current && validation.isSuccess && !error,
    error,
    failed: current && validation.isError,
    retry: validation.refetch,
  };
}
