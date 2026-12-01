import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readServiceHost } from "@platform/service/host.ts";

const maximumSnapshotBytes = 256 * 1024;
const maximumTtlMs = 300_000;
const archiveAddress = "https://document-archive.invalid/";
const snapshotKey = "document";

type DocumentIdentity = Readonly<{ locale: string; generation: string | null }>;
type Snapshot = Readonly<{ value: string; expiresAt: number }>;
type ArchiveNamespace = Readonly<{
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string, init?: RequestInit): Promise<Response> };
}>;
type ArchiveStorage = Readonly<{
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  setAlarm(time: number): Promise<void>;
}>;

export function documentArchiveNamespace(locals: unknown, origin: URL) {
  const { environment } = readServiceHost(locals);
  const hosts = environment.CLOUDFLARE_DOCUMENT_ARCHIVE_HOSTS;
  const namespace = environment.DOCUMENT_ARCHIVE as ArchiveNamespace | undefined;
  if (typeof namespace?.get !== "function" || typeof namespace.idFromName !== "function" || typeof hosts !== "string" ||
    !hosts.split(",").some(host => host.trim().toLowerCase() === origin.hostname)) return;
  return namespace;
}

export function openDocumentArchive(locals: unknown, origin: URL, key: string, version: DocumentIdentity) {
  const namespace = documentArchiveNamespace(locals, origin);
  if (!namespace) return;
  const name = createHash("sha256").update(JSON.stringify([key, version.locale, version.generation])).digest("hex");
  const stub = () => namespace.get(namespace.idFromName(name));
  return {
    async get() {
      try {
        const response = await stub().fetch(archiveAddress, { signal: AbortSignal.timeout(1000) });
        if (response.ok) return await response.text();
      } catch { return undefined; }
    },
    async put(value: string) {
      if (Buffer.byteLength(value) > maximumSnapshotBytes) return false;
      try {
        const response = await stub().fetch(archiveAddress, { method: "PUT", body: value, signal: AbortSignal.timeout(1000) });
        return response.status === 204;
      } catch { return false; }
    },
  };
}

export class DocumentArchiveDurableObject {
  private readonly storage: ArchiveStorage;
  private pending = Promise.resolve();

  constructor(state: { storage: ArchiveStorage }) {
    this.storage = state.storage;
  }

  async fetch(request: Request) {
    if (new URL(request.url).pathname !== "/") return new Response(null, { status: 404 });
    if (request.method === "GET") {
      const current = await this.storage.get<Snapshot>(snapshotKey);
      return current && current.expiresAt > Date.now() ? new Response(current.value) : new Response(null, { status: 404 });
    }
    if (request.method !== "PUT") return new Response(null, { status: 405 });
    const value = await request.text();
    if (Buffer.byteLength(value) > maximumSnapshotBytes) return new Response(null, { status: 413 });
    const parsed = parseSnapshot(value);
    if (!parsed) return new Response(null, { status: 400 });
    const ready = await this.exclusive(async () => {
      const current = await this.storage.get<Snapshot>(snapshotKey);
      const now = Date.now();
      if (current && current.expiresAt >= parsed.expiresAt && current.expiresAt > now) return true;
      if (parsed.expiresAt <= now) return false;
      await this.storage.setAlarm(parsed.expiresAt);
      await this.storage.put(snapshotKey, parsed);
      return true;
    });
    return new Response(null, { status: ready ? 204 : 409 });
  }

  async alarm() {
    await this.exclusive(async () => {
      const current = await this.storage.get<Snapshot>(snapshotKey);
      if (!current) return;
      if (current.expiresAt > Date.now()) await this.storage.setAlarm(current.expiresAt);
      else await this.storage.delete(snapshotKey);
    });
  }

  private exclusive<T>(run: () => Promise<T>) {
    const task = this.pending.then(run);
    this.pending = task.then(() => undefined, () => undefined);
    return task;
  }
}

function parseSnapshot(value: string): Snapshot | undefined {
  try {
    const parsed = JSON.parse(value);
    if (parsed?.status === 200 && typeof parsed.expiresAt === "number" && Number.isFinite(parsed.expiresAt) &&
      parsed.expiresAt <= Date.now() + maximumTtlMs && /^text\/html\b/i.test(parsed.headers?.["content-type"] ?? "")) {
      return { value, expiresAt: parsed.expiresAt };
    }
  } catch { return undefined; }
}
