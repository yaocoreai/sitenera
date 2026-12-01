export type NamespaceKey = string;

const segmentPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const keyPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)*$/;

export function isNamespaceSegment(value: string): boolean {
  return segmentPattern.test(value);
}

export function assertNamespaceSegment(
  value: string,
  label = "Namespace segment",
): asserts value is NamespaceKey {
  if (!isNamespaceSegment(value)) throw new TypeError(`Invalid ${label}: ${value}`);
}

export function isNamespaceKey(value: string): boolean {
  return keyPattern.test(value);
}

export function assertNamespaceKey(
  value: string,
  label = "Namespace key",
): asserts value is NamespaceKey {
  if (value.length > 512 || !isNamespaceKey(value)) throw new TypeError(`Invalid ${label}: ${value}`);
}

export function splitNamespace(value: NamespaceKey): readonly string[] {
  assertNamespaceKey(value);
  return Object.freeze(value.split("."));
}

export function namespaceBelongsTo(namespace: NamespaceKey, owner: NamespaceKey): boolean {
  return namespace.startsWith(`${owner}.`);
}

export function findLongestNamespace<T>(
  namespace: NamespaceKey,
  entries: ReadonlyMap<NamespaceKey, T>,
): T | undefined {
  let candidate = namespace;
  while (candidate) {
    const matched = entries.get(candidate);
    if (matched !== undefined) return matched;
    const separator = candidate.lastIndexOf(".");
    if (separator < 0) return undefined;
    candidate = candidate.slice(0, separator);
  }
  return undefined;
}
