import { Card, CardContent, CardHeader, CardTitle } from "@admin/common/ui/card";
import { formatCompactCount } from "@admin/common/utils/format";

type Metric = { key: string; label: string; value: number };

export function PaymentMetricCards({ items, loading = false }: { items: readonly Metric[]; loading?: boolean }) {
  return <div className="flex min-w-0 gap-3 overflow-x-auto">
    {items.map(({ key, label, value }) => <Card key={key} className="min-w-40 flex-1 shrink-0 gap-1 py-3">
      <CardHeader className="px-4"><CardTitle className="text-xs font-medium text-muted-foreground">{label}</CardTitle></CardHeader>
      <CardContent className="px-4 text-xl font-semibold tabular-nums">{loading ? "—" : formatCompactCount(value)}</CardContent>
    </Card>)}
  </div>;
}
