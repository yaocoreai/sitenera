import { createReadonlyRegistry, type ReadonlyRegistry } from './registry.ts';

export function defineBackgroundDefinitionRegistry<T extends Readonly<{ key: string }>>(
  definitions: readonly T[],
  kind: string,
): ReadonlyRegistry<T> {
  return createReadonlyRegistry(
    definitions.map((definition) => [definition.key, definition] as const),
    `${kind} definition`,
  );
}
