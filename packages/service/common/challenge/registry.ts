import type {
  ChallengeDependencies,
  ChallengeMethod,
  ChallengeProvider,
  ChallengeProviderDefinition,
  ChallengeProviderModule,
} from "./contracts.ts";

const methods = ["slider-only", "slider", "email"] as const;

export function defineChallengeProvider(definition: ChallengeProviderDefinition) {
  if (!methods.includes(definition.method)) {
    throw new TypeError(`Invalid challenge provider method: ${definition.method}`);
  }
  if (typeof definition.load !== "function") {
    throw new TypeError(`Challenge provider loader is required: ${definition.method}`);
  }
  return Object.freeze(definition);
}

export function defineChallengeProviders(definitions: readonly ChallengeProviderDefinition[]) {
  const seen = new Set<ChallengeMethod>();
  for (const definition of definitions) {
    if (seen.has(definition.method)) {
      throw new TypeError(`Duplicate challenge provider: ${definition.method}`);
    }
    seen.add(definition.method);
  }
  return Object.freeze([...definitions]);
}

export function createChallengeProviderRegistry(
  definitions: readonly ChallengeProviderDefinition[],
  dependencies: ChallengeDependencies,
) {
  const byMethod = new Map(definitions.map((definition) => [definition.method, definition]));
  const loaded = new Map<ChallengeMethod, Promise<ChallengeProvider>>();
  return Object.freeze({
    methods: () => Object.freeze([...byMethod.keys()]),
    async resolve(method: ChallengeMethod) {
      const definition = byMethod.get(method);
      if (!definition) throw new TypeError(`Challenge method is not registered: ${method}`);
      const existing = loaded.get(method);
      if (existing) return existing;
      const pending = definition.load().then((module: ChallengeProviderModule) => {
        if (typeof module?.createChallengeProvider !== "function") {
          throw new TypeError(`Challenge provider factory is invalid: ${method}`);
        }
        const provider = module.createChallengeProvider(dependencies);
        if (!provider || provider.method !== method) {
          throw new TypeError(`Challenge provider identity mismatch: ${method}`);
        }
        return provider;
      });
      loaded.set(method, pending);
      try {
        return await pending;
      } catch (error) {
        loaded.delete(method);
        throw error;
      }
    },
  });
}
