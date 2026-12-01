import { createContext } from "react";

export type RowActionMenuItem = Readonly<{ label: string; disabled: boolean; menuPath?: readonly string[] }>;
export type RowActionMenus = Map<string, () => RowActionMenuItem[]>;

export const RowActionMenusContext = createContext<RowActionMenus | null>(null);
