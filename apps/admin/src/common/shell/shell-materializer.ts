import type {
  AdminShellActionHandler,
  AdminShellContribution,
  AdminShellHeaderToolDefinition,
  AdminShellHeaderToolSlot,
  AdminShellMenuGroupDefinition,
  AdminShellMenuItemDefinition,
} from "./definition";
import type {
  AdminShellHeaderTool,
  AdminShellIdentity,
  AdminShellIdentitySwitcher,
  AdminShellMenuGroup,
  AdminShellMenuItem,
} from "./shell";
import { msg } from "@admin/common/i18n";

function resolveAction(
  action: string,
  handlers: Readonly<Record<string, AdminShellActionHandler>>,
) {
  const handler = handlers[action];
  if (!handler) throw new Error(`Unknown admin shell action: ${action}`);
  return handler;
}

function materializeMenuItem(
  item: AdminShellMenuItemDefinition,
  handlers: Readonly<Record<string, AdminShellActionHandler>>,
): AdminShellMenuItem {
  if (item.type === "link") return item;
  const handler = resolveAction(item.action, handlers);
  return { ...item, onSelect: () => handler() };
}

export function materializeAccount(
  groups: readonly AdminShellMenuGroupDefinition[],
  contributions: readonly AdminShellContribution[],
  handlers: Readonly<Record<string, AdminShellActionHandler>>,
): Readonly<{
  identity?: AdminShellIdentity;
  groups: readonly AdminShellMenuGroup[];
}> {
  const identities = contributions.filter(
    (item) => item.surface === "account-identity",
  );
  if (identities.length > 1)
    throw new Error(msg("Admin shell account identity has multiple providers"));
  const itemsBySlot = new Map<string, AdminShellMenuItemDefinition[]>();
  for (const contribution of contributions)
    if (contribution.surface === "account-menu")
      itemsBySlot.set(contribution.slotKey, [
        ...(itemsBySlot.get(contribution.slotKey) ?? []),
        ...contribution.items,
      ]);
  const knownSlots = new Set(
    groups.flatMap((group) =>
      group.items
        .filter((item) => item.type === "slot")
        .map((item) => item.key),
    ),
  );
  for (const slotKey of itemsBySlot.keys())
    if (!knownSlots.has(slotKey))
      throw new Error(`Unknown admin account menu slot: ${slotKey}`);

  const keys = new Set<string>();
  const result = groups.map<AdminShellMenuGroup>((group) => {
    if (keys.has(group.key))
      throw new Error(`Duplicate admin account menu key: ${group.key}`);
    keys.add(group.key);
    const items = group.items.flatMap((item) =>
      item.type === "slot" ? (itemsBySlot.get(item.key) ?? []) : [item],
    );
    for (const item of items) {
      if (keys.has(item.key))
        throw new Error(`Duplicate admin account menu key: ${item.key}`);
      keys.add(item.key);
    }
    return {
      key: group.key,
      items: items.map((item) => materializeMenuItem(item, handlers)),
    };
  });
  return {
    identity:
      identities[0]?.surface === "account-identity"
        ? identities[0].identity
        : undefined,
    groups: result.filter((group) => group.items.length > 0),
  };
}

function materializeHeaderTool(
  tool: AdminShellHeaderToolDefinition,
  handlers: Readonly<Record<string, AdminShellActionHandler>>,
): AdminShellHeaderTool {
  if (tool.type === "action") {
    const handler = resolveAction(tool.action, handlers);
    return { ...tool, onSelect: () => handler() };
  }
  if (tool.type === "menu")
    return {
      ...tool,
      items: tool.items.map((item) => materializeMenuItem(item, handlers)),
    };
  return tool;
}

export function materializeHeaderTools(
  template: readonly (
    AdminShellHeaderToolDefinition | AdminShellHeaderToolSlot
  )[],
  contributions: readonly AdminShellContribution[],
  handlers: Readonly<Record<string, AdminShellActionHandler>>,
): readonly AdminShellHeaderTool[] {
  const toolsBySlot = new Map<string, AdminShellHeaderToolDefinition[]>();
  for (const contribution of contributions)
    if (contribution.surface === "header-tools")
      toolsBySlot.set(contribution.slotKey, [
        ...(toolsBySlot.get(contribution.slotKey) ?? []),
        ...contribution.tools,
      ]);
  const knownSlots = new Set(
    template.filter((item) => item.type === "slot").map((item) => item.key),
  );
  for (const slotKey of toolsBySlot.keys())
    if (!knownSlots.has(slotKey))
      throw new Error(`Unknown admin header tool slot: ${slotKey}`);
  const tools = template.flatMap((item) =>
    item.type === "slot" ? (toolsBySlot.get(item.key) ?? []) : [item],
  );
  const keys = new Set<string>();
  for (const tool of tools) {
    if (keys.has(tool.key))
      throw new Error(`Duplicate admin header tool key: ${tool.key}`);
    keys.add(tool.key);
  }
  return tools.map((tool) => materializeHeaderTool(tool, handlers));
}

export function materializeShellIdentity(
  fallback: AdminShellIdentity,
  contributions: readonly AdminShellContribution[],
): AdminShellIdentity {
  return contributions.reduce((identity, item) => {
    if (item.surface !== "shell-identity") return identity;
    const patch = item.identity;
    return {
      ...identity,
      ...(patch.visual ? { visual: patch.visual } : {}),
      ...(patch.title ? { title: patch.title } : {}),
      ...("description" in patch ? { description: patch.description || undefined } : {}),
    };
  }, fallback);
}

export function materializeIdentitySwitcher(
  contributions: readonly AdminShellContribution[],
  handlers: Readonly<Record<string, AdminShellActionHandler>>,
): AdminShellIdentitySwitcher | undefined {
  const switchers = contributions.filter(
    (item) => item.surface === "identity-switcher",
  );
  if (switchers.length > 1)
    throw new Error(msg("Admin shell identity has multiple switcher providers"));
  const contribution = switchers[0];
  if (!contribution || contribution.surface !== "identity-switcher")
    return undefined;
  const handler = resolveAction(contribution.switcher.selectAction, handlers);
  return {
    ...contribution.switcher,
    onSelect: (id) => void handler(id),
  };
}
