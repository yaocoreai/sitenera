const paragraphSettingKey = /^__paragraph_\d+$/;

/** Drop editor-only paragraph keys. The same object is returned when nothing was stored. */
export function omitStoredParagraphValues(value: unknown): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const child = omitStoredParagraphValues(item);
      if (child !== item) changed = true;
      return child;
    });
    return changed ? next : value;
  }
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(record)) {
    if (paragraphSettingKey.test(key)) {
      changed = true;
      continue;
    }
    const cleaned = omitStoredParagraphValues(child);
    if (cleaned !== child) changed = true;
    next[key] = cleaned;
  }
  return changed ? next : value;
}

export function omitParagraphContentJson(json: string) {
  const parsed = JSON.parse(json) as unknown;
  const cleaned = omitStoredParagraphValues(parsed);
  return cleaned === parsed ? json : JSON.stringify(cleaned);
}
