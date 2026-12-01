export type CmsIdentityState =
  | Readonly<{ kind: "unknown"; sessions: null }>
  | Readonly<{ kind: "anonymous" | "guest" | "member"; sessions: Readonly<{ guest: boolean; member: boolean }> }>;

export type CmsIdentity = Readonly<{
  read(): Promise<CmsIdentityState>;
  ensureGuest(): Promise<CmsIdentityState>;
  signIn(input: Readonly<{ identifier: string; password: string; verificationTicket: string }>): Promise<CmsIdentityState>;
  signOut(kind: "guest" | "member"): Promise<CmsIdentityState>;
  subscribe(handler: (state: CmsIdentityState) => void): () => void;
}>;

type IdentityRequest = (method: string, path: string, body?: unknown) => Promise<{
  ok: boolean;
  status: number;
  data: unknown;
}>;

export async function cmsBrowserRequest(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { accept: "application/json" };
  const init: RequestInit = { method, credentials: "same-origin", headers, cache: "no-store" };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const response = await fetch(path, init);
  return { ok: response.ok, status: response.status, data: await response.json().catch(() => null) };
}

export function createCmsIdentity(
  request: IdentityRequest,
  onError: (error: unknown) => void,
  preview = false,
  locks: Pick<LockManager, "request"> | undefined = globalThis.navigator?.locks,
): CmsIdentity {
  const unknown: CmsIdentityState = Object.freeze({ kind: "unknown", sessions: null });
  const handlers = new Set<(state: CmsIdentityState) => void>();
  let state: CmsIdentityState | undefined;
  let queue = Promise.resolve();
  let reading: Promise<CmsIdentityState> | undefined;
  let ensuring: Promise<CmsIdentityState> | undefined;

  function enqueue<T>(work: () => Promise<T>) {
    const next = queue.then(work);
    queue = next.then(() => {}, () => {});
    return next;
  }

  function notify(handler: (state: CmsIdentityState) => void, snapshot: CmsIdentityState) {
    try {
      handler(snapshot);
    } catch (error) {
      onError(error);
    }
  }

  function publish(next: CmsIdentityState, force = false) {
    if (force || state?.kind !== next.kind || state.sessions?.guest !== next.sessions?.guest || state.sessions?.member !== next.sessions?.member) {
      state = next;
      for (const handler of [...handlers]) notify(handler, next);
    }
    return next;
  }

  async function call(method: string, path: string, body?: unknown) {
    const result = await request(method, path, body);
    const envelope = result.data as { data?: unknown; error?: { message?: string } } | null;
    if (!result.ok) throw new Error(envelope?.error?.message || "Could not complete the identity request.");
    return envelope?.data;
  }

  async function load() {
    const current = await call("GET", "/_/public/identity/read") as { sessions?: { guest?: unknown; member?: unknown } } | undefined;
    const { guest, member } = current?.sessions ?? {};
    if (typeof guest !== "boolean" || typeof member !== "boolean") throw new Error("Could not read the current identity.");
    return Object.freeze({
      kind: member ? "member" as const : guest ? "guest" as const : "anonymous" as const,
      sessions: Object.freeze({ guest, member }),
    });
  }

  async function refresh(force = false) {
    try {
      return publish(preview ? unknown : await load(), force);
    } catch {
      return publish(unknown, force);
    }
  }

  function read() {
    reading ??= enqueue(() => refresh()).finally(() => {
      reading = undefined;
    });
    return reading;
  }

  function change(method: string, path: string, body?: unknown) {
    return enqueue(async () => {
      if (preview) throw new Error("Identity changes are unavailable in preview.");
      await call(method, path, body);
      return refresh(true);
    });
  }

  async function establishGuest() {
    const current = await load();
    publish(current);
    if (current.sessions.guest) {
      await call("GET", "/_/public/guest-session/read");
      return current;
    }
    await call("POST", "/_/public/guest-session/create", {});
    return refresh();
  }

  return Object.freeze({
    read,
    ensureGuest() {
      if (preview) return Promise.reject(new Error("Visitor sessions are unavailable in preview."));
      ensuring ??= enqueue(() => locks
        ? locks.request("sitenera.identity.ensure-guest", establishGuest)
        : establishGuest()).finally(() => {
        ensuring = undefined;
      });
      return ensuring;
    },
    signIn(input) {
      return change("POST", "/_/public/member-session/create", input);
    },
    signOut(kind) {
      if (kind !== "guest" && kind !== "member") return Promise.reject(new TypeError("Choose a session to sign out."));
      return change("DELETE", kind === "guest" ? "/_/public/guest-session/delete" : "/_/member/member-session/delete");
    },
    subscribe(handler) {
      handlers.add(handler);
      if (state) notify(handler, state);
      else void read();
      return () => { handlers.delete(handler); };
    },
  });
}

let standaloneIdentity: CmsIdentity | undefined;

export function browserIdentity() {
  return globalThis.window?.cms?.identity ?? (standaloneIdentity ??= createCmsIdentity(cmsBrowserRequest, (error) => {
    console.error(error);
  }));
}
