import { useQuery } from "@tanstack/react-query";
import { configApi } from "@admin/api/modules/config";

export function usePaymentCurrency() {
  const query = useQuery({ queryKey: ["internal", "payment", "currency"], queryFn: () => configApi.read("payment.currency") });
  return typeof query.data?.value === "string" ? query.data.value.toUpperCase() : undefined;
}
