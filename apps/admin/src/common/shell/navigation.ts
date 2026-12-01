import type { LucideIcon } from "lucide-react";

import type { Message } from "@admin/common/i18n";

export type AdminSidebarMenuItem = Readonly<{
  type: "menu";
  key: string;
  label: string;
  href: string;
  routeLabel?: Message;
  literalLabel?: boolean;
  icon?: LucideIcon;
}>;

export type AdminSidebarMenuGroup = Readonly<{
  type: "group";
  key: string;
  label: string;
  icon?: LucideIcon;
  children: readonly AdminSidebarMenuItem[];
}>;

export type AdminSidebarMenuSlot = Readonly<{
  type: "slot";
  key: string;
}>;

export type AdminSidebarMenuNode = AdminSidebarMenuItem | AdminSidebarMenuGroup;

export type AdminSidebarMenuTemplateNode =
  AdminSidebarMenuNode | AdminSidebarMenuSlot;

export type AdminSidebarMenuSection = Readonly<{
  type: "section";
  key: string;
  label: string;
  children: readonly AdminSidebarMenuNode[];
}>;

export type AdminSidebarMenuTemplateSection = Readonly<{
  type: "section";
  key: string;
  label: string;
  children: readonly AdminSidebarMenuTemplateNode[];
}>;

export type AdminNavigationContribution = Readonly<{
  slotKey: string;
  children: readonly AdminSidebarMenuNode[];
}>;
