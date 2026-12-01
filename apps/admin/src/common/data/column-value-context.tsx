import { createContext, useContext, useMemo, type ReactNode } from "react";

import type { ColumnValueRegistry, ColumnValueRenderer } from "@admin/common/data/column-value";

const ColumnValueLayerContext = createContext<readonly ColumnValueRegistry[]>([]);
const ColumnValueOverrideContext = createContext<ColumnValueRegistry | null>(null);

export function ColumnValueLayer({
  registry,
  children,
}: {
  registry: ColumnValueRegistry;
  children: ReactNode;
}) {
  const parent = useContext(ColumnValueLayerContext);
  const value = useMemo(() => [...parent, registry], [parent, registry]);
  return <ColumnValueLayerContext.Provider value={value}>{children}</ColumnValueLayerContext.Provider>;
}

export function ColumnValueOverride({
  registry,
  children,
}: {
  registry?: ColumnValueRegistry;
  children: ReactNode;
}) {
  return <ColumnValueOverrideContext.Provider value={registry ?? null}>{children}</ColumnValueOverrideContext.Provider>;
}

export function useColumnValueRenderer(type: string | undefined): ColumnValueRenderer | undefined {
  const override = useContext(ColumnValueOverrideContext);
  const layers = useContext(ColumnValueLayerContext);
  if (!type) return undefined;
  const replaced = override?.[type];
  if (replaced) return replaced;
  for (const layer of layers) {
    const renderer = layer[type];
    if (renderer) return renderer;
  }
  return undefined;
}
