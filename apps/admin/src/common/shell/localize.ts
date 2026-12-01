import type { Locale } from "@admin/common/i18n/locale";
import { resolveMessage, type Message } from "@admin/common/i18n";
import type {
  AdminSidebarMenuItem,
  AdminSidebarMenuNode,
  AdminSidebarMenuSection,
} from "./navigation";
import type {
  AdminShellHeaderTool,
  AdminShellIdentitySwitcher,
  AdminShellMenuGroup,
  AdminShellMenuItem,
} from "./shell";

function text(_locale: Locale, message: Message) {
  return resolveMessage(message);
}

function localizeMenuItem(locale: Locale, item: AdminShellMenuItem) {
  return { ...item, label: text(locale, item.label) };
}

export function localizeNavigation(
  locale: Locale,
  sections: readonly AdminSidebarMenuSection[],
): readonly AdminSidebarMenuSection[] {
  return presentNavigation(locale, () => undefined, sections);
}

export function presentNavigation(
  locale: Locale,
  sourceLabel: (value: string) => string | undefined,
  sections: readonly AdminSidebarMenuSection[],
): readonly AdminSidebarMenuSection[] {
  return sections.map((section) => ({
    ...section,
    label: presentLabel(locale, sourceLabel, section.label),
    children: section.children.map((child) => presentNode(locale, sourceLabel, child)),
  }));
}

function presentLabel(
  locale: Locale,
  sourceLabel: (value: string) => string | undefined,
  label: Message,
) {
  if (typeof label === "string") {
    const themed = sourceLabel(label);
    if (themed !== undefined) return themed;
  }
  return text(locale, label);
}

function presentNode(
  locale: Locale,
  sourceLabel: (value: string) => string | undefined,
  node: AdminSidebarMenuNode,
): AdminSidebarMenuNode {
  if (node.type === "menu") return presentMenuItem(locale, sourceLabel, node);
  return {
    ...node,
    label: presentLabel(locale, sourceLabel, node.label),
    children: node.children.map((item) => presentMenuItem(locale, sourceLabel, item)),
  };
}

function presentMenuItem(
  locale: Locale,
  sourceLabel: (value: string) => string | undefined,
  item: AdminSidebarMenuItem,
): AdminSidebarMenuItem {
  const routeLabel = item.routeLabel === undefined ? undefined : text(locale, item.routeLabel);
  if (item.literalLabel) {
    return {
      ...item,
      ...(routeLabel !== undefined ? { routeLabel } : {}),
    };
  }
  const label = presentLabel(locale, sourceLabel, item.label);
  const themed = typeof item.label === "string" ? sourceLabel(item.label) : undefined;
  const nextRoute = typeof routeLabel === "string" && themed !== undefined && themed !== item.label && routeLabel.includes(item.label)
    ? routeLabel.split(item.label).join(themed)
    : routeLabel;
  return {
    ...item,
    label,
    ...(nextRoute !== undefined ? { routeLabel: nextRoute } : {}),
  };
}

export function localizeAccountGroups(
  locale: Locale,
  groups: readonly AdminShellMenuGroup[],
): readonly AdminShellMenuGroup[] {
  return groups.map((group) => ({
    ...group,
    items: group.items.map((item) => localizeMenuItem(locale, item)),
  }));
}

export function localizeHeaderTools(
  locale: Locale,
  tools: readonly AdminShellHeaderTool[],
): readonly AdminShellHeaderTool[] {
  return tools.map((tool) => {
    if (tool.type === "menu") {
      return {
        ...tool,
        label: text(locale, tool.label),
        items: tool.items.map((item) => localizeMenuItem(locale, item)),
      };
    }
    if (tool.type === "link" || tool.type === "action")
      return { ...tool, label: text(locale, tool.label) };
    return tool;
  });
}

export function localizeIdentitySwitcher(
  locale: Locale,
  switcher: AdminShellIdentitySwitcher,
): AdminShellIdentitySwitcher {
  return {
    ...switcher,
    label: text(locale, switcher.label),
    emptyMessage: text(locale, switcher.emptyMessage),
  };
}
