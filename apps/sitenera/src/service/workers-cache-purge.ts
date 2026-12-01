export type WorkersCachePurge = (options: { tags: string[] }) => Promise<unknown>;
type PendingPurge = ReturnType<typeof Promise.withResolvers<unknown>>;

const collectionWindowMs = 50;
const maxTagsPerPurge = 100;

export function batchWorkersCachePurge(purge: WorkersCachePurge): WorkersCachePurge {
  const pending = new Map<string, PendingPurge>();
  let scheduled = false;

  async function flush() {
    const batch = [...pending.entries()].slice(0, maxTagsPerPurge);
    for (const [tag] of batch) pending.delete(tag);
    try {
      const result = await purge({ tags: batch.map(([tag]) => tag) });
      for (const [, entry] of batch) entry.resolve(result);
    } catch (error) {
      for (const [, entry] of batch) entry.reject(error);
    } finally {
      scheduled = pending.size > 0;
      if (scheduled) setTimeout(() => void flush(), collectionWindowMs);
    }
  }

  return options => {
    if (options.tags.length !== 1) return purge(options);
    const tag = options.tags[0]!;
    const existing = pending.get(tag);
    if (existing) return existing.promise;
    const entry = Promise.withResolvers<unknown>();
    pending.set(tag, entry);
    if (!scheduled) {
      scheduled = true;
      setTimeout(() => void flush(), collectionWindowMs);
    }
    return entry.promise;
  };
}
