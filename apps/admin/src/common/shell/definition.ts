import type { ComponentType } from "react";
import type { LucideIcon } from "lucide-react";
import type {
  AdminNavigationContribution,
  AdminSidebarMenuTemplateSection,
} from "./navigation";
import type { AdminShellIdentity, AdminShellSwitcherOption } from "./shell";

export type AdminShellActionHandler = (value?: string) => void | Promise<void>;

export type AdminShellMenuItemDefinition =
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
      action: string;
      icon?: LucideIcon;
      variant?: "default" | "destructive";
    }>;

export type AdminShellMenuSlot = Readonly<{
  type: "slot";
  key: string;
}>;

export type AdminShellMenuGroupDefinition = Readonly<{
  key: string;
  items: readonly (AdminShellMenuItemDefinition | AdminShellMenuSlot)[];
}>;

export type AdminShellHeaderToolDefinition =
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
      action: string;
      icon: LucideIcon;
      badge?: string | number;
    }>
  | Readonly<{
      type: "menu";
      key: string;
      label: string;
      icon: LucideIcon;
      badge?: string | number;
      items: readonly AdminShellMenuItemDefinition[];
    }>
  | Readonly<{ type: "locale"; key: string }>
  | Readonly<{ type: "theme-toggle"; key: string }>
  | Readonly<{ type: "font-size"; key: string }>
  | Readonly<{
      type: "widget";
      key: string;
      component: ComponentType;
    }>;

export type AdminShellHeaderToolSlot = Readonly<{
  type: "slot";
  key: string;
}>;

export type AdminShellIdentitySwitcherDefinition = Readonly<{
  label: string;
  selectedId: string;
  options: readonly AdminShellSwitcherOption[];
  emptyMessage: string;
  selectAction: string;
}>;

export type AdminShellIdentitySwitcherContribution = Readonly<{
  surface: "identity-switcher";
  switcher: AdminShellIdentitySwitcherDefinition;
}>;

export type AdminShellNavigationContribution = Readonly<{
  surface: "navigation";
  contribution: AdminNavigationContribution;
}>;

export type AdminShellIdentityContribution = Readonly<{
  surface: "shell-identity";
  identity: Partial<Pick<AdminShellIdentity, "visual" | "title" | "description">>;
}>;

export type AdminShellAccountIdentityContribution = Readonly<{
  surface: "account-identity";
  identity: AdminShellIdentity;
}>;

export type AdminShellAccountMenuContribution = Readonly<{
  surface: "account-menu";
  slotKey: string;
  items: readonly AdminShellMenuItemDefinition[];
}>;

export type AdminShellHeaderToolsContribution = Readonly<{
  surface: "header-tools";
  slotKey: string;
  tools: readonly AdminShellHeaderToolDefinition[];
}>;

export type AdminShellContribution =
  | AdminShellIdentitySwitcherContribution
  | AdminShellIdentityContribution
  | AdminShellNavigationContribution
  | AdminShellAccountIdentityContribution
  | AdminShellAccountMenuContribution
  | AdminShellHeaderToolsContribution;

export type AdminShellProviderContext = Readonly<{
  pathname: string;
  scopeId: string;
  account?: Readonly<{
    id: string;
    title: string;
    description?: string;
    avatarUrl?: string;
  }>;
}>;

type ProviderBase = Readonly<{
  key: string;
}>;

export type AdminShellContextProvider<
  TContribution extends AdminShellContribution = AdminShellContribution,
> = ProviderBase &
  Readonly<{
    kind: "context";
    contribute: (
      context: AdminShellProviderContext,
    ) => readonly TContribution[];
  }>;

export type AdminShellQueryProvider<
  TContribution extends AdminShellContribution = AdminShellContribution,
> = ProviderBase &
  Readonly<{
    kind: "query";
    enabled: (context: AdminShellProviderContext) => boolean;
    queryKey: (context: AdminShellProviderContext) => readonly unknown[];
    load: (context: AdminShellProviderContext) => Promise<unknown>;
    staleTime?: number;
    gcTime?: number;
    contribute: (
      data: unknown,
      context: AdminShellProviderContext,
    ) => readonly TContribution[];
  }>;

export type AdminShellProvider<
  TContribution extends AdminShellContribution = AdminShellContribution,
> =
  | AdminShellContextProvider<TContribution>
  | AdminShellQueryProvider<TContribution>;

export type AdminShellDefinition = Readonly<{
  identity: Readonly<{
    fallback: AdminShellIdentity;
    providers: readonly AdminShellProvider<AdminShellIdentityContribution>[];
    switcherProvider?: AdminShellProvider<AdminShellIdentitySwitcherContribution>;
  }>;
  navigation: Readonly<{
    template: readonly AdminSidebarMenuTemplateSection[];
    providers: readonly AdminShellProvider<AdminShellNavigationContribution>[];
  }>;
  account: Readonly<{
    identityProvider?: AdminShellProvider<AdminShellAccountIdentityContribution>;
    groups: readonly AdminShellMenuGroupDefinition[];
    providers: readonly AdminShellProvider<AdminShellAccountMenuContribution>[];
  }>;
  header: Readonly<{
    breadcrumbs: boolean;
    tools: readonly (
      AdminShellHeaderToolDefinition | AdminShellHeaderToolSlot
    )[];
    providers: readonly AdminShellProvider<AdminShellHeaderToolsContribution>[];
  }>;
}>;

export function defineAdminShell(definition: AdminShellDefinition) {
  return definition;
}

export function defineAdminShellQueryProvider<
  TData,
  TContribution extends AdminShellContribution,
>(
  provider: Omit<
    AdminShellQueryProvider<TContribution>,
    "load" | "contribute"
  > &
    Readonly<{
      load: (context: AdminShellProviderContext) => Promise<TData>;
      contribute: (
        data: TData,
        context: AdminShellProviderContext,
      ) => readonly TContribution[];
    }>,
): AdminShellQueryProvider<TContribution> {
  return {
    ...provider,
    load: provider.load,
    contribute: (data, context) => provider.contribute(data as TData, context),
  };
}

export function defineAdminShellContextProvider<
  TContribution extends AdminShellContribution,
>(provider: AdminShellContextProvider<TContribution>) {
  return provider;
}
