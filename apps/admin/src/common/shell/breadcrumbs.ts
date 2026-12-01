import type { Message } from "@admin/common/i18n";
import type { AdminSidebarMenuSection } from "./navigation";
import { resolveAdminNavigationMatch } from "./navigation-match";
import { msg } from "@admin/common/i18n";

export type BreadcrumbSegment = {
  label: string;
  href?: string;
};

function breadcrumbLabel(label: string, routeLabel?: Message) {
  return typeof routeLabel === "string" ? routeLabel : label;
}

export function resolveBreadcrumbSegments(
  pathname: string,
  sections: readonly AdminSidebarMenuSection[],
): BreadcrumbSegment[] {
  const firstChild = sections[0]?.children[0];
  const homeMenu =
    firstChild?.type === "menu" ? firstChild : firstChild?.children[0];
  const home = homeMenu
    ? {
        label: breadcrumbLabel(homeMenu.label, homeMenu.routeLabel),
        href: homeMenu.href,
      }
    : { label: msg("Home"), href: "/" };
  const matched = resolveAdminNavigationMatch(pathname, sections);
  if (!matched) return [home];
  if (matched.menu.href === home.href) return [{ label: home.label }];

  const segments: BreadcrumbSegment[] = [
    home,
    { label: matched.section.label },
  ];
  if (matched.group) segments.push({ label: matched.group.label });
  segments.push({
    label: breadcrumbLabel(matched.menu.label, matched.menu.routeLabel),
  });
  return segments;
}
