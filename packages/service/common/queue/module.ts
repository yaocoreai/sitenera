import { memoizeAsync } from './lazy.ts';
import type { EventSubscriberDefinition } from "../event/service.ts";
import type { BackgroundHandlerModule } from './handler.ts';
import { backgroundIdentityKey } from './handler.ts';
import type { BackgroundHandlerModuleSource } from './handler-registry.ts';
import type { JobDefinition } from './job/definition.ts';
import type { ScheduleDefinition } from "../schedule/service.ts";

export type BackgroundHandlerLoader<TPayload = unknown, TContext = unknown> = () => Promise<
  BackgroundHandlerModule<TPayload, TContext, any>
>;

export type JobModule<TPayload = unknown> = Readonly<{
  definition: JobDefinition<TPayload>;
  loadHandler: BackgroundHandlerLoader<any, any>;
}>; 
export type SubscriberModule<TPayload = unknown> = Readonly<{
  definition: EventSubscriberDefinition<TPayload>;
  loadHandler: BackgroundHandlerLoader<any, any>;
}>;
export type ScheduleModule = Readonly<{
  definition: ScheduleDefinition;
  loadHandler: BackgroundHandlerLoader<any, any>;
}>;

export const defineJobModule = <T>(module: JobModule<T>): JobModule<T> =>
  freezeModule(module, "Job");
export const defineSubscriberModule = <T>(
  module: SubscriberModule<T>,
): SubscriberModule<T> => freezeModule(module, "Subscriber");
export const defineScheduleModule = (module: ScheduleModule): ScheduleModule =>
  freezeModule(module, "Schedule");

type ModuleGroup<TDefinition> = Readonly<{
  definitions: readonly TDefinition[];
  loadHandlers: () => Promise<BackgroundHandlerModuleSource>;
}>;

export function defineJobModules(
  input: ModuleGroup<JobDefinition<any>>,
): readonly JobModule<any>[] {
  return defineModules('job', input, defineJobModule);
}

export function defineSubscriberModules(
  input: ModuleGroup<EventSubscriberDefinition<any>>,
): readonly SubscriberModule<any>[] {
  return defineModules('subscriber', input, defineSubscriberModule);
}

export function defineScheduleModules(
  input: ModuleGroup<ScheduleDefinition>,
): readonly ScheduleModule[] {
  return defineModules('schedule', input, defineScheduleModule);
}

function defineModules<
  TDefinition extends Readonly<{ key: string }>,
  TModule extends Readonly<{
    definition: TDefinition;
    loadHandler: BackgroundHandlerLoader;
  }>,
>(
  kind: 'job' | 'subscriber' | 'schedule',
  input: ModuleGroup<TDefinition>,
  define: (module: TModule) => TModule,
): readonly TModule[] {
  const loadHandlers = memoizeAsync(async () => (await input.loadHandlers()).handlers);
  return Object.freeze(input.definitions.map((definition) => define({
    definition,
    async loadHandler() {
      const identity = backgroundIdentityKey({ kind, key: definition.key });
      const handler = (await loadHandlers()).get(identity);
      if (!handler) throw new TypeError(`Missing Background Handler: ${identity}`);
      return handler;
    },
  } as TModule)));
}

function freezeModule<T extends Readonly<{ loadHandler: unknown }>>(
  module: T,
  kind: string,
): T {
  if (typeof module.loadHandler !== "function")
    throw new TypeError(`${kind} Handler loader is required`);
  return Object.freeze(module);
}
