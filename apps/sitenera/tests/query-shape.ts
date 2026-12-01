export function matchesQueryPrefix(sql: string, prefix: string): boolean {
  const normalize = (value: string) => value.replace(/"[a-z_]+"\./g, "").replace(/[()"\s]/g, "").toLowerCase();
  return normalize(sql).startsWith(normalize(prefix));
}
