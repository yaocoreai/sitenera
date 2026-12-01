import type { ModelFields } from "../entry/model-fields.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { collectFixedInputReferences } from "../entry/fixed-references.ts";

export type SiteFieldsSnapshot = Readonly<{
  version: 1;
  schema: ModelFields;
  fields: Readonly<Record<string, JsonValue>>;
}>;

export function siteTranslatedReferencesSafe(snapshot: SiteFieldsSnapshot, fields: Readonly<Record<string, unknown>>) {
  const identity = (reference: { resourceType: string; resourceId: string; referenceKey?: string }) => JSON.stringify([reference.resourceType, reference.resourceId, reference.referenceKey ?? null]);
  const indexed = new Set(collectFixedInputReferences(snapshot.schema, snapshot.fields).map(identity));
  return collectFixedInputReferences(snapshot.schema, fields).every((reference) => indexed.has(identity(reference)));
}

