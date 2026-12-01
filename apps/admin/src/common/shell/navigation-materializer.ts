import type {
  AdminNavigationContribution,
  AdminSidebarMenuNode,
  AdminSidebarMenuSection,
  AdminSidebarMenuTemplateSection,
} from "./navigation";

function assertUniqueKeys(sections: readonly AdminSidebarMenuSection[]) {
  const keys = new Set<string>();
  const register = (key: string) => {
    if (keys.has(key))
      throw new Error(`Duplicate admin navigation key: ${key}`);
    keys.add(key);
  };

  for (const section of sections) {
    register(section.key);
    for (const child of section.children) {
      register(child.key);
      if (child.type === "group")
        for (const item of child.children) register(item.key);
    }
  }
}

export function materializeAdminNavigation(
  template: readonly AdminSidebarMenuTemplateSection[],
  contributions: readonly AdminNavigationContribution[],
): readonly AdminSidebarMenuSection[] {
  const slotKeys = new Set<string>();
  for (const section of template)
    for (const child of section.children)
      if (child.type === "slot") {
        if (slotKeys.has(child.key))
          throw new Error(`Duplicate admin navigation slot: ${child.key}`);
        slotKeys.add(child.key);
      }

  const childrenBySlot = new Map<string, AdminSidebarMenuNode[]>();
  for (const contribution of contributions) {
    if (!slotKeys.has(contribution.slotKey))
      throw new Error(`Unknown admin navigation slot: ${contribution.slotKey}`);
    childrenBySlot.set(contribution.slotKey, [
      ...(childrenBySlot.get(contribution.slotKey) ?? []),
      ...contribution.children,
    ]);
  }

  const sections = template
    .map<AdminSidebarMenuSection>((section) => ({
      type: "section",
      key: section.key,
      label: section.label,
      children: section.children
        .flatMap((child) =>
          child.type === "slot"
            ? (childrenBySlot.get(child.key) ?? [])
            : [child],
        )
        .filter((child) => child.type !== "group" || child.children.length > 0),
    }))
    .filter((section) => section.children.length > 0);
  assertUniqueKeys(sections);
  return sections;
}
