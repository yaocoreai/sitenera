/** Test doubles declare the supported methods and fail on unexpected access. */
export function testDouble<T extends object>(methods: Partial<T>): T {
  return new Proxy(methods, {
    get(target, key, receiver) {
      if (key === "then" || Reflect.has(target, key)) return Reflect.get(target, key, receiver);
      throw new Error(`Unexpected test double property: ${String(key)}`);
    },
  }) as T;
}
