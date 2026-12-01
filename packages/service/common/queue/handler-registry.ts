import { createReadonlyRegistry, type ReadonlyRegistry } from './registry.ts';
import {
  backgroundIdentityKey,
  type BackgroundHandlerModule,
} from './handler.ts';

export type BackgroundHandlerRegistry = ReadonlyRegistry<
  BackgroundHandlerModule<any, any, any>
>;

export type BackgroundHandlerModuleSource = Readonly<{
  handlers: BackgroundHandlerRegistry;
}>;

export function defineBackgroundHandlers(
  handlers: readonly BackgroundHandlerModule<any, any, any>[],
): BackgroundHandlerRegistry {
  return createReadonlyRegistry(
    handlers.map((handler) => [backgroundIdentityKey(handler.identity), handler] as const),
    'Background Handler',
  );
}
