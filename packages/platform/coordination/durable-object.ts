import { validateCoordinationTtl } from "@platform/coordination/claim.ts";

export type CoordinationDurableObjectState = Readonly<{
  storage: Readonly<{
    get<T>(key: string): Promise<T | undefined>;
    put<T>(key: string, value: T): Promise<void>;
    deleteAll(): Promise<void>;
    setAlarm(time: number | Date): Promise<void>;
  }>;
}>;

export class CoordinationDurableObjectCore {
  private readonly state: CoordinationDurableObjectState;
  private gate: Promise<void>;

  constructor(state: CoordinationDurableObjectState) {
    this.state = state;
    this.gate = Promise.resolve();
  }

  async fetch(request: Request) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/claim") {
      return new Response(null, { status: 404 });
    }
    const input = (await request.json()) as { ttlMs?: number };
    const ttlMs = input.ttlMs ?? Number.NaN;
    try {
      validateCoordinationTtl(ttlMs);
    } catch {
      return Response.json({ error: "invalid claim TTL" }, { status: 400 });
    }
    return this.exclusive(async () => {
      const now = Date.now();
      const expiresAt = (await this.state.storage.get<number>("claim.expiresAt")) ?? 0;
      if (expiresAt > now) return Response.json({ claimed: false });
      const next = now + ttlMs;
      await this.state.storage.put("claim.expiresAt", next);
      await this.state.storage.setAlarm(next);
      return Response.json({ claimed: true });
    });
  }

  async alarm() {
    await this.exclusive(async () => {
      const expiresAt = (await this.state.storage.get<number>("claim.expiresAt")) ?? 0;
      if (expiresAt > Date.now()) return;
      await this.state.storage.deleteAll();
    });
  }

  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = this.gate.then(run);
    this.gate = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
