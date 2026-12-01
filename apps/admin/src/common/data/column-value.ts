import type { ReactNode } from "react";

export type ColumnValueRendererProps = {
  type: string;
  value: unknown;
  fields?: readonly unknown[];
  summaryLabel?: string;
  labels?: ReadonlyMap<string, string>;
  images?: ReadonlyMap<string, string>;
  assets?: ReadonlyMap<string, unknown>;
  previews?: ReadonlyMap<string, unknown>;
};

export type ColumnValueRenderer = (props: ColumnValueRendererProps) => ReactNode;

export type ColumnValueRegistry = Partial<Record<string, ColumnValueRenderer>>;
