import type { JobDefinition } from './job/definition.ts'
import type { EventSubscriberDefinition } from "../event/service.ts"
import type { ScheduleDefinition, ScheduleTrigger } from "../schedule/service.ts"
import type { BackgroundCapabilityAccess, BackgroundCapabilityName } from "./access.ts";
import type {
  JobExecutionContext,
  ScheduleExecutionContext,
  SubscriberExecutionContext,
} from "./context.ts";

export type BackgroundHandlerIdentity =
  | Readonly<{ kind: "job"; key: string }>
  | Readonly<{ kind: "subscriber"; key: string }>
  | Readonly<{ kind: "schedule"; key: string }>;

export type JobHandler<TPayload = unknown> = (
  payload: TPayload,
  context: JobExecutionContext,
) => Promise<void>;
export type SubscriberHandler<TPayload = unknown> = (
  payload: TPayload,
  context: SubscriberExecutionContext,
) => Promise<void>;
export type ScheduleHandler = (
  trigger: ScheduleTrigger,
  context: ScheduleExecutionContext,
) => Promise<void>;

export type BackgroundHandlerModule<
  TPayload = unknown,
  TContext = unknown,
  TRequired extends BackgroundCapabilityName = BackgroundCapabilityName,
> =
  Readonly<{
    identity: BackgroundHandlerIdentity;
    required: readonly TRequired[];
    create(
      capabilities: BackgroundCapabilityAccess<TRequired>,
    ): ((payload: TPayload, context: TContext) => Promise<void>) | Promise<(payload: TPayload, context: TContext) => Promise<void>>;
  }>;

export function defineJobHandler<
  TDefinition extends JobDefinition<any>,
  const TRequired extends readonly (BackgroundCapabilityName)[],
>(
  definition: TDefinition,
  input: Readonly<{
    required: TRequired;
    create(capabilities: BackgroundCapabilityAccess<TRequired[number]>): JobHandler<JobPayload<TDefinition>> | Promise<JobHandler<JobPayload<TDefinition>>>;
  }>,
): BackgroundHandlerModule<JobPayload<TDefinition>, JobExecutionContext, TRequired[number]> {
  return freezeHandler({
    identity: Object.freeze({ kind: "job", key: definition.key }),
    required: Object.freeze([...input.required]),
    create: input.create,
  });
}

export function defineSubscriberHandler<
  TDefinition extends EventSubscriberDefinition<any>,
  const TRequired extends readonly (BackgroundCapabilityName)[],
>(
  definition: TDefinition,
  input: Readonly<{
    required: TRequired;
    create(capabilities: BackgroundCapabilityAccess<TRequired[number]>): SubscriberHandler<SubscriberPayload<TDefinition>> | Promise<SubscriberHandler<SubscriberPayload<TDefinition>>>;
  }>,
): BackgroundHandlerModule<SubscriberPayload<TDefinition>, SubscriberExecutionContext, TRequired[number]> {
  return freezeHandler({
    identity: Object.freeze({ kind: "subscriber", key: definition.key }),
    required: Object.freeze([...input.required]),
    create: input.create,
  });
}

export function defineScheduleHandler<
  const TRequired extends readonly (BackgroundCapabilityName)[],
>(
  definition: ScheduleDefinition,
  input: Readonly<{
    required: TRequired;
    create(capabilities: BackgroundCapabilityAccess<TRequired[number]>): ScheduleHandler | Promise<ScheduleHandler>;
  }>,
): BackgroundHandlerModule<ScheduleTrigger, ScheduleExecutionContext, TRequired[number]> {
  return freezeHandler({
    identity: Object.freeze({ kind: "schedule", key: definition.key }),
    required: Object.freeze([...input.required]),
    create: input.create,
  });
}

function freezeHandler<
  TPayload,
  TContext,
  TRequired extends BackgroundCapabilityName,
>(module: BackgroundHandlerModule<TPayload, TContext, TRequired>) {
  if (new Set(module.required).size !== module.required.length)
    throw new TypeError(`Duplicate Background Handler capability: ${backgroundIdentityKey(module.identity)}`);
  if (typeof module.create !== 'function')
    throw new TypeError(`Background Handler factory is required: ${backgroundIdentityKey(module.identity)}`);
  return Object.freeze(module);
}

export const backgroundIdentityKey = (identity: BackgroundHandlerIdentity) =>
  `${identity.kind}:${identity.key}`;

type JobPayload<TDefinition> =
  TDefinition extends JobDefinition<infer TPayload> ? TPayload : never;
type SubscriberPayload<TDefinition> =
  TDefinition extends EventSubscriberDefinition<infer TPayload> ? TPayload : never;
