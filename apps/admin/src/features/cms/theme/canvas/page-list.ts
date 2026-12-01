export function canvasPageListModules(moduleIds: readonly string[], listed: ReadonlySet<string>) {
  const pending = new Set<string>();
  const modules: string[] = [];
  for (const moduleId of moduleIds) {
    if (!moduleId || listed.has(moduleId) || pending.has(moduleId)) continue;
    pending.add(moduleId);
    modules.push(moduleId);
  }
  return modules;
}

export function joinInflight<T>(flights: Map<string, Promise<T>>, key: string, start: () => Promise<T>) {
  const current = flights.get(key);
  if (current) return current;
  const request = Promise.resolve().then(start).finally(() => {
    if (flights.get(key) === request) flights.delete(key);
  });
  flights.set(key, request);
  return request;
}

const modulePageFlights = new Map<string, Promise<unknown>>();

export function shareModulePageList<T>(moduleId: string, start: () => Promise<T>) {
  return joinInflight(modulePageFlights as Map<string, Promise<T>>, moduleId, start);
}
