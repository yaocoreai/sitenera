import { assertNamespaceKey } from "../queue/service.ts";
import type {
  AIAgentDefinition,
  AIProviderDefinition,
  AIRunHookDefinition,
  AIToolModuleDefinition,
  AIToolModuleSource,
} from "./contracts.ts";

export type AIRegistry = Readonly<{
  providers: ReadonlyMap<string, AIProviderDefinition>;
  agents: ReadonlyMap<string, AIAgentDefinition>;
  toolModules: readonly AIToolModuleDefinition[];
  hooks: readonly AIRunHookDefinition[];
  toolOwners: ReadonlyMap<string, string>;
}>;

export function defineAIModule(
  key: string,
  toolKeys: readonly string[],
  load: () => Promise<AIToolModuleSource>,
): AIToolModuleDefinition {
  assertNamespaceKey(key, "AI tool module key");
  if (!Array.isArray(toolKeys) || toolKeys.length < 1) {
    throw new TypeError(`AI tool module requires tool keys: ${key}`);
  }
  const keys = Object.freeze([...toolKeys]);
  for (const toolKey of keys) assertNamespaceKey(toolKey, "AI tool key");
  if (new Set(keys).size !== keys.length) {
    throw new TypeError(`Duplicate AI tool module key: ${key}`);
  }
  if (typeof load !== "function") throw new TypeError(`Invalid AI tool module: ${key}`);
  let pending: Promise<AIToolModuleSource> | undefined;
  return Object.freeze({
    key,
    toolKeys: keys,
    load() {
      if (pending) return pending;
      const current = load();
      pending = current;
      current.catch(() => {
        if (pending === current) pending = undefined;
      });
      return current;
    },
  });
}

export function defineAIRegistry(input: Readonly<{
  providers: readonly AIProviderDefinition[];
  agents: readonly AIAgentDefinition[];
  toolModules?: readonly AIToolModuleDefinition[];
  hooks?: readonly AIRunHookDefinition[];
}>): AIRegistry {
  const providers = indexBy(input.providers, "AI provider");
  const agents = indexBy(input.agents, "AI agent");
  const toolModules = Object.freeze([...(input.toolModules ?? [])]);
  const hooks = Object.freeze([...(input.hooks ?? [])]);
  const moduleKeys = new Set<string>();
  const toolOwners = new Map<string, string>();
  for (const module of toolModules) {
    if (moduleKeys.has(module.key)) throw new TypeError(`Duplicate AI tool module: ${module.key}`);
    moduleKeys.add(module.key);
    for (const toolKey of module.toolKeys) {
      const owner = toolOwners.get(toolKey);
      if (owner) throw new TypeError(`Duplicate AI tool: ${toolKey}`);
      toolOwners.set(toolKey, module.key);
    }
  }
  for (const agent of agents.values()) {
    if (!providers.has(agent.provider)) {
      throw new TypeError(`AI agent provider is not registered: ${agent.key} -> ${agent.provider}`);
    }
    for (const toolKey of agent.tools) {
      if (!toolOwners.has(toolKey)) {
        throw new TypeError(`AI agent tool is not registered: ${agent.key} -> ${toolKey}`);
      }
    }
  }
  const hookKeys = new Set<string>();
  for (const hook of hooks) {
    if (hookKeys.has(hook.key)) throw new TypeError(`Duplicate AI hook: ${hook.key}`);
    hookKeys.add(hook.key);
    for (const agent of hook.agents) {
      if (!agents.has(agent)) throw new TypeError(`AI hook agent is not registered: ${hook.key} -> ${agent}`);
    }
  }
  return Object.freeze({
    providers,
    agents,
    toolModules,
    hooks,
    toolOwners,
  });
}

function indexBy<T extends Readonly<{ key: string }>>(
  items: readonly T[],
  label: string,
): ReadonlyMap<string, T> {
  const result = new Map<string, T>();
  for (const item of items) {
    if (result.has(item.key)) throw new TypeError(`Duplicate ${label}: ${item.key}`);
    result.set(item.key, item);
  }
  return result;
}
