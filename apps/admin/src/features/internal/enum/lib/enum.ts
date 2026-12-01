export const ENUM_MENU_NODE_KEY = 'internal-enum';
export type EnumNode = Readonly<{
  id: string;
  kind: 'catalog' | 'item';
  key: string;
  code?: string;
  label: string;
  visibility?: 'private' | 'public';
  revision?: number;
  hasChildren: boolean;
  children?: readonly EnumNode[];
}>;
