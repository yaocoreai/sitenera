import type { Schema } from "@platform/schema/index.ts";
import type { SchemaToolkit } from "../../../common/route/validator.ts";
import { cmsSummaryRoles } from "../contract/summary-role.ts";
import { cmsVisibilities } from "../contract/visibility.ts";
import type { ThemeInstallProperty } from "./service.ts";

type Path = { parent?: Path; segments: (string | number)[] };
type Pending =
  | { leave: object }
  | { source: unknown; property: boolean; assign: (result: Record<string, unknown>) => void; path?: Path };

function segments(path?: Path) {
  const parts: (string | number)[][] = [];
  for (let node = path; node; node = node.parent) parts.push(node.segments);
  return parts.reverse().flat();
}

export function themePropertySchema(s: SchemaToolkit): Schema<unknown, ThemeInstallProperty> {
  const valueFields = {
    type: s.string().trim().min(1).max(32),
    locale: s.boolean().optional(),
    reference: s.string().trim().min(1).max(128).optional(),
    fields: s.array(s.unknown()).optional(),
    items: s.unknown().optional(),
    options: s.array(s.object({
      label: s.string().trim().min(1).max(128),
      value: s.union([s.string().trim().min(1).max(128), s.number()]),
    }).strip()).max(100).optional(),
    columns: s.array(s.string().trim().min(1).max(128)).max(50).optional(),
    columnForm: s.string().trim().min(1).max(128).optional(),
    minItems: s.number().optional(),
    maxItems: s.number().optional(),
    maxDepth: s.number().optional(),
    min: s.number().optional(),
    max: s.number().optional(),
    step: s.number().optional(),
    unit: s.string().trim().min(1).max(32).optional(),
    area: s.string().trim().min(1).optional(),
    presentation: s.object({
      control: s.string().trim().min(1).optional(),
      sortable: s.boolean().optional(),
      stableId: s.boolean().optional(),
    }).strip().optional(),
  };
  const property = s.object({
    ...valueFields,
    key: s.string().trim().min(1).max(128),
    label: s.string().trim().min(1).max(128),
    description: s.string().trim().max(500).optional(),
    required: s.boolean().optional(),
    default: s.json().optional(),
    searchable: s.boolean().optional(),
    summary: s.enum(cmsSummaryRoles).optional(),
    visibility: s.enum(cmsVisibilities).optional(),
  }).strip();
  const value = s.object(valueFields).strip();

  return property.check((root, context) => {
    const pending: Pending[] = [];
    function enqueueChildren(result: Record<string, unknown>, path?: Path) {
      if (result.items !== undefined) {
        pending.push({ source: result.items, property: false, path: { parent: path, segments: ["items"] },
          assign: child => { result.items = child; } });
      }
      if (Array.isArray(result.fields)) {
        const fields = result.fields;
        const children = new Array<Record<string, unknown>>(fields.length);
        result.fields = children;
        for (let i = fields.length - 1; i >= 0; i--) {
          pending.push({ source: fields[i], property: true, path: { parent: path, segments: ["fields", i] },
            assign: child => { children[i] = child; } });
        }
      }
    }
    enqueueChildren(root);
    const ancestors = new Set<object>();
    while (pending.length) {
      const node = pending.pop()!;
      if ("leave" in node) {
        ancestors.delete(node.leave);
        continue;
      }
      if (typeof node.source === "object" && node.source && ancestors.has(node.source)) {
        context.issue({ code: "cyclic_value", path: segments(node.path), message: "Value must not contain a cycle" });
        return;
      }
      const schema = node.property ? property : value;
      const parsed = schema.safeParse(node.source, { abortEarly: true });
      if (!parsed.success) {
        for (const issue of parsed.issues) context.issue({ ...issue, path: [...segments(node.path), ...issue.path] });
        return;
      }
      const { fields, items } = parsed.data;
      const result: Record<string, unknown> = parsed.data;
      node.assign(result);
      if (!fields?.length && items === undefined) continue;
      ancestors.add(node.source as object);
      pending.push({ leave: node.source as object });
      enqueueChildren(result, node.path);
    }
  }) as Schema<unknown, ThemeInstallProperty>;
}
