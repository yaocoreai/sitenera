import type { PublicRefs } from "./payload.ts";
import { readTemplatePath, resolveTemplateExpressionValue } from "./template.ts";

type FieldRecord = Readonly<{ id?: string; fields?: Readonly<Record<string, unknown>> }>;
type FieldModule = FieldRecord & Readonly<{ key?: string; name?: string; routePrefix?: string }>;
type FieldContext = Readonly<{
  entry?: FieldRecord;
  module?: FieldModule;
  refs?: PublicRefs;
  origin?: string;
  fallback?: unknown;
}>;

export function resolveFieldExpression(expression: unknown, context: FieldContext): unknown {
  const { entry, module, refs, fallback } = context;
  return evaluateField(expression, context, { entry, module, refs, setting: { value: fallback } });
}

export function resolveFieldsExpression(
  expression: unknown,
  context: FieldContext & Readonly<{
    module: FieldModule & Readonly<{ key: string }>;
    moduleKeys?: readonly string[];
  }>,
): unknown {
  const { entry, module, moduleKeys = [module.key], refs, fallback } = context;
  const shared = { refs, setting: { value: fallback } };
  const current = { entry, module };
  const prefix = `${module.key}.`;
  const candidates = moduleKeys.map((key) => `${key}.`).sort((a, b) => b.length - a.length);
  return evaluateField(expression, context, shared, (path) => {
    const match = candidates.find((candidate) =>
      path.startsWith(candidate) && /^(?:module|entry)(?:\.|$)/.test(path.slice(candidate.length)));
    if (match === undefined) return readTemplatePath(shared, path);
    return match === prefix ? readTemplatePath(current, path.slice(match.length)) : undefined;
  });
}

function evaluateField(expression: unknown, context: FieldContext, values: object, readValue?: (path: string) => unknown) {
  if (typeof expression !== "string" || !expression.trim()) return context.fallback;
  try {
    return resolveTemplateExpressionValue(expression, values, context.origin ?? "http://localhost", readValue);
  } catch {
    return undefined;
  }
}
