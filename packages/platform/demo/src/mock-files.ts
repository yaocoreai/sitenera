export async function loadMockFiles<T>(
  modules: Record<string, () => Promise<unknown>>,
  isDefinition: (value: unknown) => value is T,
  helper: string,
) {
  return Promise.all(Object.entries(modules).map(async ([file, load]) => {
    try {
      const value = await load();
      if (!isDefinition(value)) throw new Error(`Expected a default export from ${helper}().`);
      return { file, value };
    } catch (error) {
      return { file, issue: `${file}: ${error instanceof Error ? error.message : String(error)}` };
    }
  }));
}
