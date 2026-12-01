import type { AnySchema, SchemaNode } from "@platform/schema/index.ts";
import { AIError } from "./errors.ts";

export function toJsonSchema(schema: AnySchema): Record<string, unknown> {
  return convert(schema.node);
}

function convert(node: SchemaNode): Record<string, unknown> {
  const description = node.description ? { description: node.description } : {};
  switch (node.kind) {
    case "string":
      return {
        type: "string",
        ...description,
        ...(node.minimumLength !== undefined ? { minLength: node.minimumLength } : {}),
        ...(node.maximumLength !== undefined ? { maxLength: node.maximumLength } : {}),
        ...(node.exactLength !== undefined
          ? { minLength: node.exactLength, maxLength: node.exactLength }
          : {}),
        ...(node.pattern ? { pattern: node.pattern } : {}),
      };
    case "number":
    case "integer":
      return {
        type: node.kind,
        ...description,
        ...(node.minimum !== undefined ? { minimum: node.minimum } : {}),
        ...(node.maximum !== undefined ? { maximum: node.maximum } : {}),
        ...(node.exclusiveMinimum !== undefined ? { exclusiveMinimum: node.exclusiveMinimum } : {}),
        ...(node.exclusiveMaximum !== undefined ? { exclusiveMaximum: node.exclusiveMaximum } : {}),
        ...(node.multipleOf !== undefined ? { multipleOf: node.multipleOf } : {}),
      };
    case "boolean":
      return { type: "boolean", ...description };
    case "null":
      return { type: "null", ...description };
    case "literal":
      return { const: node.value, ...description };
    case "enum":
      return { enum: [...node.values], ...description };
    case "array":
      return {
        type: "array",
        items: convert(node.item.node),
        ...description,
        ...(node.minimumItems !== undefined ? { minItems: node.minimumItems } : {}),
        ...(node.maximumItems !== undefined ? { maxItems: node.maximumItems } : {}),
      };
    case "object": {
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const [key, property] of Object.entries(node.shape)) {
        const unwrapped = unwrap(property.node);
        properties[key] = convert(unwrapped.node);
        if (!unwrapped.optional) required.push(key);
      }
      return {
        type: "object",
        properties,
        ...(required.length ? { required } : {}),
        additionalProperties: node.unknownKeys === "passthrough" || node.unknownKeys === "catchall",
        ...description,
      };
    }
    case "record":
      return {
        type: "object",
        additionalProperties: convert(node.value.node),
        ...description,
        ...(node.minimumProperties !== undefined ? { minProperties: node.minimumProperties } : {}),
        ...(node.maximumProperties !== undefined ? { maxProperties: node.maximumProperties } : {}),
      };
    case "nullable":
      return { anyOf: [convert(node.inner.node), { type: "null" }], ...description };
    case "json":
      return { ...description };
    default:
      throw new AIError(`AI tool schema cannot be sent to the model: ${node.kind}`);
  }
}

function unwrap(node: SchemaNode): Readonly<{ node: SchemaNode; optional: boolean }> {
  let current = node;
  let optional = false;
  while (current.kind === "optional" || current.kind === "default") {
    optional = true;
    current = current.inner.node;
  }
  return { node: current, optional };
}
