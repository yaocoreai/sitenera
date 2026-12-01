import type { z } from "zod";

import type { AppDataFilterSearchField } from "@admin/common/data/data-filter-search";
import { sameFormObjectDraftValue } from "@admin/common/form/form-draft-merge";
import { normalizeFormFieldPath, readFormPath, withFormPathValue } from "@admin/common/form/form-path";

export async function validateDataFilterValues<TValues extends object>(
  schema: z.ZodType<TValues>,
  restored: TValues,
  defaults: TValues,
  fields: readonly AppDataFilterSearchField[],
): Promise<TValues> {
  const changed = new Map<string, unknown>();
  for (const { name } of fields) {
    if (!name) continue;
    const path = normalizeFormFieldPath(name);
    const fallback = readFormPath(defaults, path);
    if (!sameFormObjectDraftValue(readFormPath(restored, path), fallback)) changed.set(path, fallback);
  }

  let candidate = restored;
  try {
    while (true) {
      const result = await schema.safeParseAsync(candidate);
      if (result.success) return result.data;
      const issues = result.error.issues.map(({ path }) => path.map(String).join("."));
      let next = candidate;
      for (const [path, fallback] of changed) {
        if (!issues.some((issue) => issue &&
          (issue === path || issue.startsWith(`${path}.`) || path.startsWith(`${issue}.`)))) continue;
        next = withFormPathValue(next, path, fallback);
        changed.delete(path);
      }
      if (next === candidate) return defaults;
      candidate = next;
    }
  } catch {
    return defaults;
  }
}
