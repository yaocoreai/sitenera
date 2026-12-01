import type { ComponentType, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import type { BreadcrumbSegment } from "./breadcrumbs";
import type { AdminSidebarMenuSection } from "./navigation";

export type AdminShellVisual =
  | Readonly<{ type: "icon"; icon: ComponentType<{ className?: string }> }>
  | Readonly<{ type: "image"; src: string; alt: string }>
  | Readonly<{ type: "avatar"; src?: string; fallback: string }>;

export type AdminShellIdentity = Readonly<{
  visual: AdminShellVisual;
  title: string;
  description?: string;
  href?: string;
}>;

export type AdminShellSwitcherOption = Readonly<{
  id: string;
  visual?: AdminShellVisual;
  title: string;
  description?: string;
}>;

export type AdminShellIdentitySwitcher = Readonly<{
  label: string;
  selectedId: string;
  options: readonly AdminShellSwitcherOption[];
  emptyMessage: string;
  onSelect: (id: string) => void;
}>;

export type AdminShellMenuItem =
  | Readonly<{
      type: "link";
      key: string;
      label: string;
      href: string;
      icon?: LucideIcon;
    }>
  | Readonly<{
      type: "action";
      key: string;
      label: string;
      icon?: LucideIcon;
      variant?: "default" | "destructive";
      onSelect: () => void | Promise<void>;
    }>;

export type AdminShellMenuGroup = Readonly<{
  key: string;
  items: readonly AdminShellMenuItem[];
}>;

export type AdminShellHeaderTool =
  | Readonly<{
      type: "link";
      key: string;
      label: string;
      href: string;
      icon: LucideIcon;
      badge?: string | number;
    }>
  | Readonly<{
      type: "action";
      key: string;
      label: string;
      icon: LucideIcon;
      badge?: string | number;
      onSelect: () => void | Promise<void>;
    }>
  | Readonly<{
      type: "menu";
      key: string;
      label: string;
      icon: LucideIcon;
      badge?: string | number;
      items: readonly AdminShellMenuItem[];
    }>
  | Readonly<{ type: "locale"; key: string }>
  | Readonly<{ type: "theme-toggle"; key: string }>
  | Readonly<{ type: "font-size"; key: string }>
  | Readonly<{
      type: "widget";
      key: string;
      component: ComponentType;
    }>;

export type AdminShellViewModel = Readonly<{
  pathname: string;
  identity: AdminShellIdentity;
  mark?: string;
  identitySwitcher?: AdminShellIdentitySwitcher;
  menus: readonly AdminSidebarMenuSection[];
  activeMenuKey?: string;
  account?: Readonly<{
    identity: AdminShellIdentity;
    groups: readonly AdminShellMenuGroup[];
  }>;
  header: Readonly<{
    breadcrumbs: readonly BreadcrumbSegment[];
    tools: readonly AdminShellHeaderTool[];
  }>;
}>;

export function resolveShellIdentity({ identity, identitySwitcher }: Pick<AdminShellViewModel, "identity" | "identitySwitcher">): AdminShellIdentity {
  const selected = identitySwitcher?.options.find((option) => option.id === identitySwitcher.selectedId);
  return selected
    ? { visual: selected.visual ?? identity.visual, title: selected.title, description: selected.description }
    : identity;
}

export type AdminShellProps = Readonly<{
  model: AdminShellViewModel;
  children: ReactNode;
}>;
