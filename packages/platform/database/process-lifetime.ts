import { log } from "@platform/log/index.ts";

type Closer = () => Promise<void>;

type StopSignal = "SIGINT" | "SIGTERM";

type ProcessEvents = {
  pid: number;
  on(event: StopSignal | "beforeExit", listener: () => void): void;
  prependListener(event: StopSignal, listener: () => void): void;
  off(event: StopSignal, listener: () => void): void;
  listeners(event: StopSignal): readonly (() => void)[];
  kill(pid: number, signal: StopSignal): void;
  exit(code: number): never;
};

type ProcessLifetime = {
  backgroundClosers: Set<Closer>;
  databaseClosers: Set<Closer>;
  retained: WeakSet<object>;
  installed: boolean;
  signal?: StopSignal;
  stopping?: Promise<void>;
};

const lifetimeKey = Symbol.for("sitenera.node-process-lifetime");
const processGlobal = globalThis as typeof globalThis & { [lifetimeKey]?: ProcessLifetime };
const lifetime = processGlobal[lifetimeKey] ??= {
  backgroundClosers: new Set(),
  databaseClosers: new Set(),
  retained: new WeakSet(),
  installed: false,
};
const { backgroundClosers, databaseClosers, retained } = lifetime;

export function isNodeProcessStopping() {
  return lifetime.signal !== undefined;
}

export function retainProcessDatabase(
  database: { close?: () => void | Promise<void> },
  options?: { beforeDatabases?: boolean },
) {
  const closers = options?.beforeDatabases ? backgroundClosers : databaseClosers;
  if (retained.has(database)) return;
  retained.add(database);
  const close = database.close?.bind(database);
  let closing: Promise<void> | undefined;
  const closer = () => closing ??= Promise.resolve()
    .then(close)
    .finally(() => { closers.delete(closer); });
  closers.add(closer);
  database.close = closer;
  installProcessLifetime();
}

export function closeDatabasesForProcessStop() {
  if (lifetime.stopping) return lifetime.stopping;
  lifetime.stopping = Promise.resolve().then(async () => {
    let failure: unknown;
    while (backgroundClosers.size || databaseClosers.size) {
      const closers = backgroundClosers.size ? backgroundClosers : databaseClosers;
      const pending = [...closers].reverse();
      closers.clear();
      for (const close of pending) {
        try {
          await close();
        } catch (error) {
          failure ??= error;
        }
      }
    }
    if (failure !== undefined) throw failure;
  }).finally(() => {
    delete lifetime.stopping;
  });
  return lifetime.stopping;
}

function installProcessLifetime() {
  if (lifetime.installed) return;
  const proc = (globalThis as unknown as { process?: ProcessEvents }).process;
  if (!proc?.on || !proc.prependListener || !proc.off || !proc.listeners || !proc.kill || typeof proc.pid !== "number") return;
  lifetime.installed = true;
  const listen = (signal: StopSignal) => {
    const onSignal = () => {
      if (isNodeProcessStopping()) return;
      if (proc.listeners(signal).some((listener) => listener !== onSignal)) return;
      lifetime.signal = signal;
      void closeDatabasesForProcessStop()
        .catch(error => log.error({ module: "database", feature: "process-stop", message: signal, error }))
        .finally(() => {
          if (proc.pid === 1) proc.exit(signal === "SIGTERM" ? 143 : 130);
          proc.off(signal, onSignal);
          proc.kill(proc.pid, signal);
        });
    };
    proc.prependListener(signal, onSignal);
  };
  listen("SIGINT");
  listen("SIGTERM");
  proc.on("beforeExit", () => {
    if (backgroundClosers.size === 0 && databaseClosers.size === 0) return;
    void closeDatabasesForProcessStop()
      .catch(error => log.error({ module: "database", feature: "process-stop", message: "beforeExit", error }));
  });
}
