export const agentActionKeyLimit = 256;

let nextReference = 0;
const scopeReferences = new WeakMap<object, Map<string, string>>();

export function agentActionKeys(scope: object, prefix: string, keys: readonly string[]) {
  const referenced = new Set(keys.filter((key) =>
    key.length > agentActionKeyLimit || key.startsWith(prefix) || JSON.stringify(key).length > 300,
  ));
  let byKey = scopeReferences.get(scope);
  if (!byKey) {
    byKey = new Map();
    scopeReferences.set(scope, byKey);
  }
  const references = new Map<string, string>();
  const originals = new Map<string, string>();
  for (const key of byKey.keys()) {
    if (!referenced.has(key)) byKey.delete(key);
  }
  for (const key of referenced) {
    const reference = byKey.get(key) ?? `${prefix}${(++nextReference).toString(36)}`;
    byKey.set(key, reference);
    references.set(key, reference);
    originals.set(reference, key);
  }
  return {
    reference: (key: string) => references.get(key) ?? key,
    resolve: (key: string) => key.startsWith(prefix) ? originals.get(key) : key,
  };
}
