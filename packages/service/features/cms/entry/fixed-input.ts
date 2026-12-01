import { ownFieldValue } from "../value/field-value.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { validateValueTypeValue, type ValueTypeFieldDefinition } from "../value/types.ts";
import { parseCmsColumnForm } from "../contract/field-key.ts";
import { CmsValidationError } from "../shared.ts";
import { encodeFixedValue } from "./fixed-codec.ts";
import type { ModelFields } from "./model-fields.ts";

export function encodeFixedInput(schema: ModelFields, values: Readonly<Record<string, unknown>>, options: Readonly<{ encode?: typeof encodeFixedValue; translated?: boolean; current?: Readonly<Record<string, unknown>> }> = {}) {
  const fields = new Map(schema.fields.map((field) => [field.key, field]));
  const scope = { ...options.current, ...values };
  const encoded: Record<string, string | number | null> = {};
  for (const [key, value] of Object.entries(values)) {
    const field = fields.get(key);
    if (!field || (options.translated && !field.locale)) throw new CmsValidationError(`Unknown or nonlocalizable CMS field: ${key}`);
    const definition = field.definition as ValueTypeFieldDefinition;
    if (!validateValueTypeValue(definition, value, scope)) throw new CmsValidationError(`Invalid CMS field value: ${key}`);
    try {
      encoded[key] = (options.encode ?? encodeFixedValue)(field, value as JsonValue);
    } catch {
      throw new CmsValidationError(`Invalid CMS field value: ${key}`);
    }
  }
  if (options.current) {
    for (const field of schema.fields) {
      if (Object.hasOwn(values, field.key) || ownFieldValue(options.current, field.key) == null) continue;
      const definition = field.definition as ValueTypeFieldDefinition;
      const source = parseCmsColumnForm(definition.columnForm);
      if (source && Object.hasOwn(values, source.field) && !validateValueTypeValue(definition, options.current[field.key], scope)) {
        throw new CmsValidationError(`Invalid CMS field value: ${field.key}`);
      }
    }
  }
  return encoded;
}
