const hexColorPattern = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function isCmsLinearGradientCss(value: string): boolean {
  const trimmed = value.trim();
  if (!/^linear-gradient\(/i.test(trimmed) || !trimmed.endsWith(")")) return false;
  let depth = 0;
  for (const ch of trimmed) {
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

export function isCmsColorValue(value: unknown): value is string {
  return typeof value === "string" && isCmsColorCss(value);
}

export function isCmsColorCss(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.toLowerCase() === "transparent") return true;
  if (hexColorPattern.test(trimmed)) return true;
  return isCmsLinearGradientCss(trimmed);
}

export function normalizeCmsColorCss(value: string): string {
  return value.trim().toLowerCase();
}
