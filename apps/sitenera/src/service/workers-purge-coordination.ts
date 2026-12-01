import { CoordinationDurableObjectCore, type CoordinationDurableObjectState } from "@platform/coordination/durable-object.ts";
import type { WorkersCachePurge } from "./workers-cache-purge.ts";

const endpoint = "https://coordination.internal/workers-cache-purge";
const journalKey = "workers-cache-purge";
const windowMs = 100;
const waitLimitMs = 30_000;
const leaseMs = 10_000;
const refillMs = 12_000;
const capacity = 25;
const maxTags = 100;
const maxRequests = 100;
const pollMs = 200;

type Submission = { tags: string[]; submittedAt: number; success?: boolean };
type Lease = { owner: string; token: string; members: string[]; expiresAt: number };
type Journal = { submissions: Record<string, Submission>; tokens: number; refilledAt: number; active?: Lease };
type Outcome = { success: boolean } | { waitMs: number } | { token: string; tags: string[] };
type Namespace = { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request): Promise<Response> } };

export function coordinateWorkersCachePurge(environment: Readonly<Record<string, unknown>>, purge: WorkersCachePurge | undefined) {
  if (!purge || environment.CLOUDFLARE_STATIC_WORKERS_CACHE_COORDINATED_PURGE !== "true") return purge;
  return async ({ tags }: { tags: string[] }) => {
    const namespace = environment.COORDINATION as Namespace | undefined;
    if (typeof namespace?.idFromName !== "function" || typeof namespace.get !== "function") {
      throw new Error("Coordinated Workers cache purge requires COORDINATION");
    }
    const stub = namespace.get(namespace.idFromName(journalKey));
    const id = crypto.randomUUID();
    const call = async (operation: string, input = {}) => {
      const response = await stub.fetch(new Request(`${endpoint}/${operation}`, {
        method: "POST", body: JSON.stringify({ id, ...input }),
      }));
      if (!response.ok) throw new Error(`Workers cache purge coordination failed: ${response.status}`);
      return await response.json() as Outcome;
    };
    const deadline = Date.now() + waitLimitMs;
    let outcome = await call("submit", { tags });
    while (Date.now() < deadline) {
      if ("success" in outcome) return outcome;
      if ("waitMs" in outcome) {
        const { waitMs } = outcome;
        await new Promise<void>(resolve => setTimeout(resolve, waitMs));
      } else {
        let success = false;
        try {
          const result = await purge({ tags: outcome.tags });
          success = !!result && typeof result === "object" && "success" in result && result.success === true;
        } finally {
          await call("finish", { token: outcome.token, success });
        }
      }
      outcome = await call("take");
    }
    throw new Error("Timed out waiting for a coordinated Workers cache purge");
  };
}

export class CoordinationDurableObject extends CoordinationDurableObjectCore {
  private readonly storage: CoordinationDurableObjectState["storage"];
  private purgeGate: Promise<unknown> = Promise.resolve();

  constructor(state: CoordinationDurableObjectState) {
    super(state);
    this.storage = state.storage;
  }

  override async fetch(request: Request) {
    const operation = new URL(request.url).pathname;
    if (!operation.startsWith("/workers-cache-purge/")) return super.fetch(request);
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const input = await request.json().catch(() => undefined) as { id?: string; tags?: string[]; token?: string; success?: boolean } | undefined;
    if (!input || typeof input.id !== "string" || !/^[a-f0-9-]{36}$/.test(input.id)) return new Response(null, { status: 400 });
    const id = input.id;
    const next = this.purgeGate.then(() => this.coordinate(operation, id, input));
    this.purgeGate = next.catch(() => {});
    return next;
  }

  private async coordinate(operation: string, id: string, input: { tags?: string[]; token?: string; success?: boolean }) {
    const now = Date.now();
    const journal: Journal = (await this.storage.get<Journal>(journalKey)) ??
      { submissions: {}, tokens: capacity, refilledAt: now };
    if (journal.active && journal.active.expiresAt <= now) await this.finish(journal, false);

    if (operation === "/workers-cache-purge/submit") {
      const tags = input.tags;
      if (!Array.isArray(tags) || !tags.length || tags.length > maxTags ||
          tags.some(tag => typeof tag !== "string" || !/^sitenera-document-[0-9a-f]{64}$/.test(tag))) {
        return new Response(null, { status: 400 });
      }
      for (const [key, value] of Object.entries(journal.submissions)) {
        if (now - value.submittedAt >= waitLimitMs + leaseMs && !journal.active?.members.includes(key)) {
          delete journal.submissions[key];
        }
      }
      if (!journal.submissions[id]) {
        if (Object.keys(journal.submissions).length >= maxRequests) return new Response(null, { status: 503 });
        journal.submissions[id] = { tags: [...new Set(tags)], submittedAt: now };
        await this.storage.put(journalKey, journal);
      }
      return Response.json({ waitMs: windowMs } satisfies Outcome);
    }
    if (operation === "/workers-cache-purge/finish") {
      if (!journal.active || journal.active.owner !== id || journal.active.token !== input.token) {
        return new Response(null, { status: 409 });
      }
      await this.finish(journal, input.success === true);
      return Response.json({ success: input.success === true } satisfies Outcome);
    }
    if (operation !== "/workers-cache-purge/take") return new Response(null, { status: 404 });
    const submission = journal.submissions[id];
    if (!submission) return new Response(null, { status: 404 });
    if (submission.success !== undefined) return Response.json({ success: submission.success } satisfies Outcome);
    if (journal.active) return Response.json({ waitMs: pollMs } satisfies Outcome);

    const pending = Object.entries(journal.submissions).filter(([, value]) =>
      value.success === undefined && now - value.submittedAt < waitLimitMs);
    const readyAt = (pending[0]?.[1].submittedAt ?? now) + windowMs;
    if (readyAt > now) return Response.json({ waitMs: readyAt - now } satisfies Outcome);
    const refills = Math.floor((now - journal.refilledAt) / refillMs);
    if (refills > 0) {
      journal.tokens = Math.min(capacity, journal.tokens + refills);
      journal.refilledAt += refills * refillMs;
    }
    if (!journal.tokens) return Response.json({ waitMs: journal.refilledAt + refillMs - now } satisfies Outcome);
    if (journal.tokens === capacity) journal.refilledAt = now;

    const members: string[] = [];
    const tags = new Set<string>();
    for (const [key, value] of pending) {
      if (tags.size + value.tags.filter(tag => !tags.has(tag)).length > maxTags) break;
      members.push(key);
      for (const tag of value.tags) tags.add(tag);
    }
    const token = crypto.randomUUID();
    journal.active = { owner: id, token, members, expiresAt: now + leaseMs };
    journal.tokens--;
    await this.storage.put(journalKey, journal);
    return Response.json({ token, tags: [...tags] } satisfies Outcome);
  }

  private async finish(journal: Journal, success: boolean) {
    for (const id of journal.active!.members) journal.submissions[id]!.success = success;
    delete journal.active;
    await this.storage.put(journalKey, journal);
  }
}
