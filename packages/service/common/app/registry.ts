import type { CapabilityDefinition } from "../capability/index.ts";

let capabilities: readonly CapabilityDefinition<string, unknown>[] | undefined;

export function resetAppCapabilities() {
  capabilities = undefined;
}

export function registerAppCapabilities(
  definitions: readonly CapabilityDefinition<string, unknown>[],
) {
  if (capabilities) throw new Error("App capabilities are already registered");
  capabilities = definitions;
}

export function registeredAppCapabilities(): readonly CapabilityDefinition<string, unknown>[] {
  if (!capabilities) throw new Error("App capabilities are not registered");
  return capabilities;
}
