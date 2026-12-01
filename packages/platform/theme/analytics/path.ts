export function normalizeAnalyticsPath(input: string) {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/") || trimmed.includes("@") || trimmed.includes("\\")) return undefined;
  let path = trimmed.split(/[?#]/, 1)[0] ?? "";
  try {
    path = decodeURIComponent(path);
  } catch {
    return undefined;
  }
  path = path.split(/[?#]/, 1)[0] ?? "";
  if (!path.startsWith("/") || path.includes("@") || path.includes("\\")) return undefined;
  path = path.replace(/\/{2,}/g, "/");
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (!path || path.length > 500) return undefined;
  return path;
}
