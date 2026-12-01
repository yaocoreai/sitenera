import type {
  AdminSidebarMenuGroup,
  AdminSidebarMenuItem,
  AdminSidebarMenuSection,
} from "./navigation";

export type AdminNavigationMatch = Readonly<{
  section: AdminSidebarMenuSection;
  group: AdminSidebarMenuGroup | null;
  menu: AdminSidebarMenuItem;
}>;

function matchesMenuPath(pathname: string, href: string) {
  const path = pathname === "/" ? pathname : pathname.replace(/\/$/, "");
  const target = href === "/" ? href : href.replace(/\/$/, "");
  return path === target || path.startsWith(`${target}/`);
}

export function resolveAdminNavigationMatch(
  pathname: string,
  sections: readonly AdminSidebarMenuSection[],
): AdminNavigationMatch | null {
  const matches: AdminNavigationMatch[] = [];
  for (const section of sections)
    for (const child of section.children) {
      if (child.type === "menu") {
        if (matchesMenuPath(pathname, child.href))
          matches.push({ section, group: null, menu: child });
        continue;
      }
      for (const menu of child.children)
        if (matchesMenuPath(pathname, menu.href))
          matches.push({ section, group: child, menu });
    }
  return (
    matches.sort(
      (left, right) => right.menu.href.length - left.menu.href.length,
    )[0] ?? null
  );
}
