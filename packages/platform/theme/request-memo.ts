const requestMemo = Symbol.for("platform.theme.requestMemo");

type RequestMemo = Map<string, Promise<unknown>>;

export function rememberRequest<T>(locals: unknown, key: string, load: () => Promise<T>): Promise<T> {
  if (!locals || typeof locals !== "object") return load();
  const record = locals as Record<symbol, RequestMemo | undefined>;
  const memo = record[requestMemo] ??= new Map();
  const cached = memo.get(key);
  if (cached) return cached as Promise<T>;
  const pending = load().catch((error: unknown) => {
    memo.delete(key);
    throw error;
  });
  memo.set(key, pending);
  return pending;
}

export function requestMemoKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => requestMemoKey(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().flatMap((key) => {
      if (record[key] === undefined) return [];
      return [`${JSON.stringify(key)}:${requestMemoKey(record[key])}`];
    }).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
