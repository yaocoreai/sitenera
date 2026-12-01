import type { EventDefinition } from "../event/service.ts";
import type {
  BackgroundHandlerLoader,
  JobModule,
  ScheduleModule,
  SubscriberModule,
} from './module.ts';
import { memoizeAsync } from './lazy.ts';
import {
  assertNamespaceKey,
  namespaceBelongsTo,
  type NamespaceKey,
} from './namespace.ts';
import { findLongestNamespace } from './namespace.ts';
import { backgroundIdentityKey } from './handler.ts';

export type BackgroundContribution = Readonly<{
  jobs?: readonly JobModule[];
  events?: readonly EventDefinition[];
  subscribers?: readonly SubscriberModule[];
  schedules?: readonly ScheduleModule[];
}>;

export type BackgroundModuleSource = Readonly<{
  background: BackgroundContribution;
}>;

export type BackgroundModule = Readonly<{
  key: NamespaceKey;
  load(): Promise<BackgroundContribution>;
}>;

type BackgroundContributionEntry = Readonly<{
  identity: string;
  key: string;
  loadHandler?: BackgroundHandlerLoader;
}>;

export function defineBackgroundContribution(input: BackgroundContribution): BackgroundContribution {
  return Object.freeze({
    jobs: Object.freeze([...(input.jobs ?? [])]),
    events: Object.freeze([...(input.events ?? [])]),
    subscribers: Object.freeze([...(input.subscribers ?? [])]),
    schedules: Object.freeze([...(input.schedules ?? [])]),
  });
}

export function defineBackgroundModule(
  key: NamespaceKey,
  source:
    | BackgroundContribution
    | (() => Promise<BackgroundModuleSource>),
): BackgroundModule {
  assertNamespaceKey(key, 'Background Module key');
  const load = typeof source === 'function'
    ? memoizeAsync(async () => (await source()).background)
    : (() => {
        const contribution = defineBackgroundContribution(source);
        return async () => contribution;
      })();
  return Object.freeze({ key, load });
}

export function defineBackgroundModules(
  modules: readonly BackgroundModule[],
): readonly BackgroundModule[] {
  const keys = new Set<string>();
  for (const module of modules) {
    assertNamespaceKey(module.key, 'Background Module key');
    if (keys.has(module.key)) throw new TypeError(`Duplicate Background Module key: ${module.key}`);
    keys.add(module.key);
  }
  return Object.freeze([...modules]);
}

export async function loadBackgroundContributions(
  modules: readonly BackgroundModule[],
  options: Readonly<{ verifyHandlers?: boolean }> = {},
) {
  const verifyHandlers = options.verifyHandlers !== false;
  const modulesByKey = new Map(modules.map((module) => [module.key, module]));
  const loaded = await Promise.all(
    modules.map(async (module) => ({ module, contribution: await module.load() })),
  );
  const identities = new Set<string>();
  for (const { module, contribution } of loaded) {
    const entries: BackgroundContributionEntry[] = [
      ...(contribution.jobs ?? []).map((value) => ({
        identity: `job:${value.definition.key}`,
        key: value.definition.key,
        loadHandler: value.loadHandler,
      })),
      ...(contribution.events ?? []).map((value) => ({
        identity: `event:${value.key}`,
        key: value.key,
      })),
      ...(contribution.subscribers ?? []).map((value) => ({
        identity: `subscriber:${value.definition.key}`,
        key: value.definition.key,
        loadHandler: value.loadHandler,
      })),
      ...(contribution.schedules ?? []).map((value) => ({
        identity: `schedule:${value.definition.key}`,
        key: value.definition.key,
        loadHandler: value.loadHandler,
      })),
    ];
    if (!entries.length)
      throw new TypeError(`Background Module must declare at least one definition: ${module.key}`);
    for (const entry of entries) {
      if (identities.has(entry.identity))
        throw new TypeError(`Duplicate Background identity: ${entry.identity}`);
      identities.add(entry.identity);
      if (!namespaceBelongsTo(entry.key, module.key))
        throw new TypeError(
          `Background definition is outside Module namespace: ${entry.identity} -> ${module.key}`,
        );
      if (findLongestNamespace(entry.key, modulesByKey) !== module)
        throw new TypeError(
          `Background definition does not resolve to its declared Module namespace: ${entry.identity} -> ${module.key}`,
        );
      if (verifyHandlers && entry.loadHandler) {
        const handler = await entry.loadHandler();
        if (backgroundIdentityKey(handler.identity) !== entry.identity)
          throw new TypeError(
            `Background Handler identity mismatch: expected ${entry.identity}`,
          );
      }
    }
  }
  return Object.freeze(loaded);
}
