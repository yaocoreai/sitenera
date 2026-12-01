import { assertBackgroundDefinitionKey, assertBackgroundDefinitionRevision } from '../definition-key.ts'

type RevisionedDefinition = Readonly<{ revision?: number }>;

export type QueueDefinition = RevisionedDefinition &
  Readonly<{
    key: string;
    transport: Readonly<{
      maxDeliveryAttempts: number;
      deadLetter?: boolean;
    }>;
  }>;

export function defineQueue(definition: QueueDefinition): QueueDefinition {
  assertBackgroundDefinitionKey(definition.key);
  assertBackgroundDefinitionRevision(definition.revision);
  if (
    !Number.isSafeInteger(definition.transport.maxDeliveryAttempts) ||
    definition.transport.maxDeliveryAttempts < 1 ||
    definition.transport.maxDeliveryAttempts > 100
  )
    throw new Error(`Invalid Queue delivery attempts for ${definition.key}`);
  return Object.freeze({
    ...definition,
    transport: Object.freeze({ ...definition.transport }),
  });
}
