import { assertCacheKey } from "./contracts.ts";
import { documentVersionEpoch, documentVersionLogicalKeys, documentVersionPrefix, parseDocumentVersionRecord } from "./document-versions.ts";

type Change = { key: string; field: string; value: string | null };
type Publication = {
  key: string;
  fields: Record<string, string | null>;
  requested: number;
  applied: number;
  nextWriteAt: number;
};
type Storage = {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  setAlarm(time: number): Promise<void>;
  deleteAlarm(): Promise<void>;
};
type Environment = {
  CLOUDFLARE_DOCUMENT_VERSION_EPOCH?: string;
  SERVICE_CACHE: { get(key: string): Promise<string | null>; put(key: string, value: string): Promise<void> };
};

const storageKey = "publication";
const writeIntervalMs = 1_100;

export class DocumentVersionPublicationDurableObject {
  private gate = Promise.resolve();
  private readonly storage: Storage;
  private readonly environment: Environment;

  constructor(state: { storage: Storage }, environment: Environment) {
    this.storage = state.storage;
    this.environment = environment;
  }

  async fetch(request: Request) {
    const url = new URL(request.url);
    if (url.pathname !== "/" || !["POST", "GET"].includes(request.method)) return new Response(null, { status: 404 });
    const change = request.method === "POST" ? await request.json().catch(() => undefined) as Change | undefined : undefined;
    const epoch = documentVersionEpoch(this.environment.CLOUDFLARE_DOCUMENT_VERSION_EPOCH);
    if (!epoch || (request.method === "POST" && !validChange(epoch, change))) return new Response(null, { status: 400 });

    return this.exclusive(async () => {
      const storage = this.storage;
      let current = await storage.get<Publication>(storageKey);
      let requested = Number(url.searchParams.get("requested"));
      if (change) {
        if (current && current.key !== change.key) return new Response(null, { status: 409 });
        if (!current) {
          const raw = await this.environment.SERVICE_CACHE.get(change.key);
          if (change.key === documentVersionPrefix + epoch + ":site" && raw === null) return new Response(null, { status: 409 });
          current = { key: change.key, fields: parseDocumentVersionRecord(raw), requested: 0, applied: 0, nextWriteAt: 0 };
        }
        current = { ...current, fields: { ...current.fields, [change.field]: change.value }, requested: current.requested + 1 };
        requested = current.requested;
        await storage.setAlarm(Math.max(Date.now() + 1, current.nextWriteAt));
        await storage.put(storageKey, current);
      }
      if (!current || !Number.isSafeInteger(requested) || requested < 1 || requested > current.requested) {
        return new Response(null, { status: 404 });
      }
      current = await this.applyWhenDue(current);
      return requested <= current.applied ? new Response(null, { status: 204 })
        : Response.json({ requested, nextWriteAt: current.nextWriteAt }, { status: 202 });
    });
  }

  async alarm() {
    await this.exclusive(async () => {
      const current = await this.storage.get<Publication>(storageKey);
      if (current) await this.applyWhenDue(current);
    });
  }

  private async applyWhenDue(current: Publication): Promise<Publication> {
    if (current.applied === current.requested) return current;
    const storage = this.storage;
    const now = Date.now();
    if (now < current.nextWriteAt) {
      await storage.setAlarm(current.nextWriteAt);
      return current;
    }
    const attempt = { ...current, nextWriteAt: now + writeIntervalMs };
    await storage.setAlarm(attempt.nextWriteAt);
    await storage.put(storageKey, attempt);
    try {
      await this.environment.SERVICE_CACHE.put(attempt.key, JSON.stringify(attempt.fields));
    } catch {
      return attempt;
    }
    const applied = { ...attempt, applied: attempt.requested, nextWriteAt: Date.now() + writeIntervalMs };
    await storage.put(storageKey, applied);
    await storage.deleteAlarm();
    return applied;
  }

  private exclusive<T>(run: () => Promise<T>) {
    const task = this.gate.then(run);
    this.gate = task.then(() => undefined, () => undefined);
    return task;
  }
}

function validChange(epoch: string, change: Change | undefined): change is Change {
  if (!change || typeof change.key !== "string" || typeof change.field !== "string" ||
    (change.value !== null && typeof change.value !== "string")) return false;
  return Object.hasOwn(documentVersionLogicalKeys(assertCacheKey(change.key), epoch), change.field);
}
