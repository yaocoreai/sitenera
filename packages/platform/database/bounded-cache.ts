export function cachedValue<T>(
  cache: Map<string, T>,
  key: string,
  limit: number,
  create: (key: string) => T,
): T {
  const existing = cache.get(key);
  if (existing !== undefined) {
    cache.delete(key);
    cache.set(key, existing);
    return existing;
  }
  const created = create(key);
  cache.set(key, created);
  if (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return created;
}
