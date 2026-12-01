import type { BaseAppContext } from "../app/context.ts";
import type { ServiceCapabilities } from "@platform/capability/contracts.ts";

const capabilityNamePattern = /^[a-z][a-zA-Z0-9]*$/;
const reservedCapabilityNames = new Set([
  "platform",
  "configuration",
  "secrets",
  "databases",
]);

export type CapabilityMethods = Readonly<{
  [K in keyof ServiceCapabilities]: () => Promise<ServiceCapabilities[K]>;
}>;

export type CapabilityFactory<
  TValue,
  TCapabilities extends object = CapabilityMethods,
> = (app: BaseAppContext & TCapabilities) => TValue | Promise<TValue>;

export type CapabilityDefinition<
  TName extends string = string,
  TValue = unknown,
> = Readonly<{
  name: TName;
  factory: CapabilityFactory<TValue, any>;
}>;

export type CapabilityValue<TDefinition> =
  TDefinition extends CapabilityDefinition<string, infer TValue> ? TValue : never;

export type CapabilityMethodsFrom<
  TDefinitions extends readonly CapabilityDefinition<string, unknown>[],
> = Readonly<{
  [TItem in TDefinitions[number] as TItem["name"]]: () => Promise<CapabilityValue<TItem>>;
}>;

export function defineCapability<
  const TName extends string,
  TValue,
  TCapabilities extends object = CapabilityMethods,
>(
  name: TName,
  factory: CapabilityFactory<TValue, TCapabilities>,
): CapabilityDefinition<TName, Awaited<TValue>> {
  assertCapabilityName(name);
  if (typeof factory !== "function") {
    throw new TypeError(`Invalid capability factory: ${name}`);
  }
  return Object.freeze({
    name,
    factory: factory as CapabilityFactory<Awaited<TValue>, any>,
  });
}

export function defineCapabilities<
  const TDefinitions extends readonly CapabilityDefinition<string, unknown>[],
>(definitions: TDefinitions): TDefinitions {
  if (!Array.isArray(definitions)) {
    throw new TypeError("Capabilities definition must be an array");
  }
  const seen = new Set<string>();
  for (const item of definitions) {
    if (!item || typeof item !== "object") {
      throw new TypeError("Invalid capability definition");
    }
    assertCapabilityName(item.name);
    if (typeof item.factory !== "function") {
      throw new TypeError(`Invalid capability factory: ${item.name}`);
    }
    if (seen.has(item.name)) {
      throw new TypeError(`Duplicate capability: ${item.name}`);
    }
    seen.add(item.name);
  }
  return Object.freeze([...definitions]) as unknown as TDefinitions;
}

export function assertCapabilityName(name: string) {
  if (typeof name !== "string" || !capabilityNamePattern.test(name)) {
    throw new TypeError(`Invalid capability name: ${String(name)}`);
  }
  if (reservedCapabilityNames.has(name)) {
    throw new TypeError(`Reserved capability name: ${name}`);
  }
}

export function createLazyResource<T>(
  label: string,
  source: T | (() => T | Promise<T>) | undefined,
): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    if (pending) return pending;
    pending = Promise.resolve()
      .then(async () => {
        if (source === undefined) {
          throw new Error(`${label} is not configured`);
        }
        const resolved = typeof source === "function"
          ? await (source as () => T | Promise<T>)()
          : source;
        if (resolved === null || resolved === undefined) {
          throw new TypeError(`${label} returned an empty value`);
        }
        return resolved;
      })
      .catch((error: unknown) => {
        pending = undefined;
        throw error;
      });
    return pending;
  };
}

export function attachCapabilities<
  const TDefinitions extends readonly CapabilityDefinition<string, unknown>[],
>(
  base: BaseAppContext,
  definitions: TDefinitions,
): BaseAppContext & CapabilityMethodsFrom<TDefinitions> {
  const validated = defineCapabilities(definitions);
  const definitionMap = new Map<string, CapabilityDefinition<string, unknown>>(
    validated.map((item) => [item.name, item]),
  );
  const pending = new Map<string, Promise<unknown>>();
  const inFlight = new Set<string>();
  const activeEdges = new Map<string, Set<string>>();

  function buildScopedApp(chain: readonly string[]): BaseAppContext & CapabilityMethods {
    const methods: Record<string, () => Promise<unknown>> = {};
    for (const [name] of definitionMap) {
      methods[name] = () => resolveCapability(name, chain);
    }
    return Object.freeze({
      ...base,
      ...methods,
    }) as BaseAppContext & CapabilityMethods;
  }

  function resolveCapability(name: string, chain: readonly string[]): Promise<unknown> {
    const ready = pending.get(name);
    if (ready && !inFlight.has(name)) return ready;
    const definition = definitionMap.get(name);
    if (!definition) {
      return Promise.reject(new TypeError(`Unknown capability: ${name}`));
    }
    const caller = chain.at(-1);
    const cycleIndex = chain.indexOf(name);
    if (cycleIndex !== -1) {
      const cycle = [...chain.slice(cycleIndex), name].join(" -> ");
      return Promise.reject(new Error(`Circular capability dependency: ${cycle}`));
    }
    if (caller !== undefined && inFlight.has(name) && hasDependencyPath(activeEdges, name, caller)) {
      const cycle = [...chain, name, caller].join(" -> ");
      return Promise.reject(new Error(`Circular capability dependency: ${cycle}`));
    }

    let current = pending.get(name);
    if (!current) {
      const nextChain = Object.freeze([...chain, name]);
      const scopedApp = buildScopedApp(nextChain);
      inFlight.add(name);
      const cleanupInFlight = () => {
        inFlight.delete(name);
        activeEdges.delete(name);
        for (const edges of activeEdges.values()) {
          edges.delete(name);
        }
      };
      current = Promise.resolve()
        .then(async () => {
          const value = await definition.factory(scopedApp);
          if (value === null || value === undefined) {
            throw new TypeError(`Capability returned an empty value: ${name}`);
          }
          return value;
        })
        .then(
          (value) => {
            cleanupInFlight();
            return value;
          },
          (error: unknown) => {
            cleanupInFlight();
            pending.delete(name);
            throw error;
          },
        );
      pending.set(name, current);
    }

    if (caller !== undefined && inFlight.has(name)) {
      let edges = activeEdges.get(caller);
      if (!edges) {
        edges = new Set();
        activeEdges.set(caller, edges);
      }
      edges.add(name);
    }

    return current;
  }

  return buildScopedApp([]) as BaseAppContext & CapabilityMethodsFrom<TDefinitions>;
}

function hasDependencyPath(
  edges: ReadonlyMap<string, ReadonlySet<string>>,
  start: string,
  target: string,
): boolean {
  const visited = new Set<string>();
  const queue = [start];
  while (queue.length > 0) {
    const node = queue.shift()!;
    if (node === target) return true;
    if (visited.has(node)) continue;
    visited.add(node);
    for (const next of edges.get(node) ?? []) {
      if (!visited.has(next)) queue.push(next);
    }
  }
  return false;
}
