import { errorText, log } from "@platform/log/index.ts";
import "@service/app/background-modules.ts";
import {
  readBackgroundHeartbeatSeconds,
  readHostBackgroundHeartbeatSeconds,
  readHostServiceRole,
  readServiceRole,
  type ServiceRole,
} from "@platform/environment/read.ts";
import { retainProcessDatabase } from "@platform/database/process-lifetime.ts";
import type {
  Coordination,
  Database,
} from "@platform/capability/contracts.ts";
import {
  openBackgroundRuntime,
  type BackgroundHost,
} from "@service/common/queue/open.ts";
import type { BackgroundRuntime } from "@service/common/queue/runtime.ts";
import type {
  BackgroundCycleResult,
  BackgroundDrainControl,
} from "@service/common/schedule/contracts.ts";
import { maximumCoordinationTtlMs } from "@platform/coordination/claim.ts";
import {
  findBackgroundDefinitionDrift,
  isBackgroundDefinitionDrift,
  isMissingRelationError,
  syncBackgroundDefinitions,
} from "@service/common/schedule/sync.ts";

export type { ServiceRole } from "@platform/environment/read.ts";
export { readBackgroundHeartbeatSeconds, readServiceRole };
export { shouldStartBackgroundLoop } from "@sitenera/service/background-loop.ts";

export type BackgroundWorkerController = Readonly<{
  role: ServiceRole;
  tick(now?: string): Promise<Readonly<{ claimed: boolean; result?: BackgroundCycleResult }>>;
  stop(): Promise<void>;
}>;

export type WorkerLoopOptions = Readonly<{
  heartbeatIntervalMs?: number;
  syncDefinitions?: boolean;
  keepAlive?: boolean;
  onError?: (error: unknown) => void;
}>;

const activeControllers = new WeakMap<object, Promise<BackgroundWorkerController>>();
const pendingOptions = new WeakMap<object, WorkerLoopOptions>();
const syncedPlatforms = new WeakSet<object>();

type BackgroundLoopClaim = { stop: () => Promise<void> };

function backgroundLoopClaims(): WeakMap<object, BackgroundLoopClaim> {
  const key = Symbol.for("sitenera.background-worker-loops");
  const holder = globalThis as typeof globalThis & { [key]?: WeakMap<object, BackgroundLoopClaim> };
  return holder[key] ??= new WeakMap();
}

export function backgroundHeartbeatLockTtlMs(intervalMs: number): number {
  return Math.max(1, Math.min(Math.floor(intervalMs * 0.9), maximumCoordinationTtlMs));
}

export function createBackgroundDrainControl(
  claimedAt: number,
  ttlMs: number,
): BackgroundDrainControl {
  return {
    drainUntilMs: claimedAt + Math.floor(ttlMs * 0.85),
    failedQueueKeys: new Set(),
    stop: { current: false },
  };
}

export async function runBackgroundTick(
  app: BackgroundHost,
  options: Readonly<{
    now?: string;
    maxPasses?: number;
    signal?: AbortSignal;
    useCoordinationLock?: boolean;
    lockTtlMs?: number;
    assistCatchupOnLockConflict?: boolean;
  }> = {},
): Promise<Readonly<{ claimed: boolean; result?: BackgroundCycleResult }>> {
  let coordination: Coordination | undefined;
  const ttlMs = Math.max(1, Math.trunc(options.lockTtlMs ?? 60_000));
  let claimedAt = Date.now();
  if (await readDefinitionDrift(app)) {
    if (!options.assistCatchupOnLockConflict) return { claimed: false };
    return {
      claimed: false,
      result: await runAssistedCatchup(app, options, false),
    };
  }
  if (options.useCoordinationLock !== false && typeof app.coordination === "function") {
    coordination = (await app.coordination()) as Coordination;
    const attemptAt = Date.now();
    const claimed = await coordination.claim("background:heartbeat", ttlMs);
    if (!claimed) {
      if (!options.assistCatchupOnLockConflict) return { claimed: false };
      try {
        if (!(await ensureDefinitionsSynced(app))) return { claimed: false };
      } catch (error) {
        if (!isBackgroundDefinitionDrift(error)) throw error;
        return { claimed: false, result: await runAssistedCatchup(app, options, false) };
      }
      return { claimed: false, result: await runAssistedCatchup(app, options, true) };
    }
    claimedAt = attemptAt;
  }
  try {
    if (!(await ensureDefinitionsSynced(app))) return { claimed: false };
  } catch (error) {
    if (isBackgroundDefinitionDrift(error)) return { claimed: false };
    throw error;
  }
  const runtime = await openBackgroundRuntime(app);
  const drain = createBackgroundDrainControl(claimedAt, ttlMs);
  const due = {
    ...(options.now ? { now: options.now } : {}),
    maxPasses: options.maxPasses ?? 10,
    drain,
    ...(options.signal ? { signal: options.signal } : {}),
  };
  const available = runtime.transport.availableCatchupSlots?.bind(runtime.transport);
  const waitForCapacity = runtime.transport.waitForCatchupCapacity?.bind(runtime.transport);
  const deadline = drain.drainUntilMs;
  const capacity = available && waitForCapacity && deadline !== undefined
    ? { available, wait: () => waitForCapacity(deadline, options.signal) }
    : undefined;
  const result = await exhaustBackgroundBacklog(
    await runtime.schedule.runDue(due),
    async () => {
      if (drain.stop.current || Date.now() >= (drain.drainUntilMs ?? Number.POSITIVE_INFINITY)) {
        return undefined;
      }
      return runtime.schedule.runDue({
        ...due,
        skipSchedules: true,
        catchupOnly: true,
      });
    },
    options.signal,
    drain.stop,
    capacity,
  );
  return { claimed: true, result };
}

export async function exhaustBackgroundBacklog(
  initial: BackgroundCycleResult,
  runDue: (previous: BackgroundCycleResult) => Promise<BackgroundCycleResult | undefined>,
  signal?: AbortSignal,
  stop?: { current: boolean },
  capacity?: Readonly<{ available(): number; wait(): Promise<boolean> }>,
): Promise<BackgroundCycleResult> {
  let result = initial;
  let latest = initial;
  let retriedWithoutProgress = false;
  for (;;) {
    if (signal?.aborted || stop?.current || latest.backlogUnavailable) break;
    const hasQueueOrEventBacklog = latest.queueReady > 0 || latest.eventsReady > 0;
    if (!hasQueueOrEventBacklog) break;
    const progressed = latest.queueDispatched > 0 || latest.eventsDispatched > 0 ||
      latest.queueRecovered > 0 || latest.eventsRecovered > 0;
    if (capacity && capacity.available() === 0) {
      if (!(await capacity.wait())) break;
      retriedWithoutProgress = false;
    } else if (!progressed) {
      if (!capacity || retriedWithoutProgress) break;
      retriedWithoutProgress = true;
    } else {
      retriedWithoutProgress = false;
      if (latest.queueDispatched < 1_000 && latest.eventsDispatched < 1_000) {
        await waitForAdaptiveDrain(signal);
      }
    }
    if (signal?.aborted || stop?.current) break;
    const next = await runDue(latest);
    if (!next) break;
    latest = next;
    result = mergeBackgroundCycles(result, latest);
  }
  return result;
}

export async function startBackgroundWorkerLoop(
  app: BackgroundHost,
  runtime?: BackgroundRuntime,
  options: WorkerLoopOptions = {},
): Promise<BackgroundWorkerController> {
  const existing = activeControllers.get(app.platform);
  if (existing) return existing;
  const mergedOptions: WorkerLoopOptions = {
    ...pendingOptions.get(app.platform),
    ...options,
  };
  if (!runtime) {
    pendingOptions.set(app.platform, mergedOptions);
    try {
      const opened = await openBackgroundRuntime(app);
      const startedByOpen = activeControllers.get(app.platform);
      if (startedByOpen) return startedByOpen;
      return startBackgroundWorkerLoop(app, opened, mergedOptions);
    } finally {
      pendingOptions.delete(app.platform);
    }
  }
  const created = initializeWorkerLoop(app, runtime, mergedOptions);
  activeControllers.set(app.platform, created);
  void created.catch(() => {
    if (activeControllers.get(app.platform) === created) {
      activeControllers.delete(app.platform);
    }
  });
  return created;
}

async function initializeWorkerLoop(
  app: BackgroundHost,
  runtime: BackgroundRuntime,
  options: WorkerLoopOptions,
): Promise<BackgroundWorkerController> {
  const role = readHostServiceRole(app.platform.environment);
  const claims = backgroundLoopClaims();
  const previous = claims.get(app.platform.environment);
  if (previous) {
    claims.delete(app.platform.environment);
    await previous.stop().catch((error: unknown) => {
      log.error({ module: "queue", feature: "worker", error: errorText(error) });
    });
  }
  if (options.syncDefinitions !== false) {
    await ensureDefinitionsSynced(app);
  }
  const abortController = new AbortController();
  const reportError =
    options.onError ??
    ((error: unknown) => {
      log.error({ module: "queue", feature: "worker", error: errorText(error) });
    });

  await runtime.startConsumers({
    signal: abortController.signal,
    onError: reportError,
  });

  const intervalMs =
    options.heartbeatIntervalMs ??
    readHostBackgroundHeartbeatSeconds(app.platform.environment) * 1_000;
  const lockTtlMs = backgroundHeartbeatLockTtlMs(intervalMs);
  let stopped = false;
  let activeTick: Promise<Readonly<{ claimed: boolean; result?: BackgroundCycleResult }>> | undefined;

  const onTickError = (error: unknown) => {
    reportError(error);
    if (error instanceof Error && error.message === "Vite module runner has been closed.") {
      void stop().catch(reportError);
    }
  };
  const triggerTick = (now?: string) => {
    if (stopped || abortController.signal.aborted) {
      return Promise.resolve({ claimed: false as const });
    }
    if (activeTick) return activeTick;
    const run = runBackgroundTick(app, {
      ...(now ? { now } : {}),
      maxPasses: 10,
      signal: abortController.signal,
      useCoordinationLock: true,
      lockTtlMs,
      assistCatchupOnLockConflict: true,
    });
    const tracked = run.finally(() => {
      if (activeTick === tracked) activeTick = undefined;
    });
    activeTick = tracked;
    void tracked.catch(() => undefined);
    return run;
  };

  const timer = setInterval(() => {
    void triggerTick().catch(onTickError);
  }, intervalMs);
  if (!options.keepAlive) {
    (timer as { unref?: () => void }).unref?.();
  }
  void triggerTick().catch(onTickError);

  let claim: BackgroundLoopClaim | undefined;
  const stop = async () => {
    if (claim && claims.get(app.platform.environment) === claim) claims.delete(app.platform.environment);
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    abortController.abort();
    activeControllers.delete(app.platform);
    if (activeTick) {
      await activeTick.catch(() => undefined);
    }
    await runtime.close();
  };
  claim = { stop: () => stop() };
  claims.set(app.platform.environment, claim);

  const lifecycle = { close: stop };
  retainProcessDatabase(lifecycle, { beforeDatabases: true });

  return Object.freeze({
    role,
    tick: triggerTick,
    stop: () => lifecycle.close(),
  });
}

function mergeBackgroundCycles(
  current: BackgroundCycleResult,
  next: BackgroundCycleResult,
): BackgroundCycleResult {
  const backlog = next.backlogUnavailable ? current : next;
  return {
    ...(next.backlogUnavailable ? { backlogUnavailable: true } : {}),
    schedulesClaimed: current.schedulesClaimed + next.schedulesClaimed,
    schedulesDispatched: current.schedulesDispatched + next.schedulesDispatched,
    schedulesFailed: current.schedulesFailed + next.schedulesFailed,
    schedulesOverdue: backlog.schedulesOverdue,
    eventsRecovered: current.eventsRecovered + next.eventsRecovered,
    eventsDispatched: current.eventsDispatched + next.eventsDispatched,
    eventsDispatchFailed: current.eventsDispatchFailed + next.eventsDispatchFailed,
    eventsReady: backlog.eventsReady,
    queueRecovered: current.queueRecovered + next.queueRecovered,
    queueDispatched: current.queueDispatched + next.queueDispatched,
    queueDispatchFailed: current.queueDispatchFailed + next.queueDispatchFailed,
    queueReady: backlog.queueReady,
    queueOldestReadyAt: backlog.queueOldestReadyAt,
    jobsCleaned: current.jobsCleaned + next.jobsCleaned,
    eventsCleaned: current.eventsCleaned + next.eventsCleaned,
    schedulesCleaned: current.schedulesCleaned + next.schedulesCleaned,
  };
}

function waitForAdaptiveDrain(signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    timer = setTimeout(finish, 200);
    signal?.addEventListener("abort", finish);
  });
}

async function readDefinitionDrift(app: BackgroundHost): Promise<string | undefined> {
  try {
    return await findBackgroundDefinitionDrift(await app.database());
  } catch (error) {
    if (isBackgroundDefinitionDrift(error)) return error.message;
    throw error;
  }
}

async function runAssistedCatchup(
  app: BackgroundHost,
  options: Readonly<{
    now?: string;
    maxPasses?: number;
    signal?: AbortSignal;
  }>,
  recoverStale: boolean,
): Promise<BackgroundCycleResult> {
  const runtime = await openBackgroundRuntime(app);
  return runtime.schedule.runDue({
    ...(options.now ? { now: options.now } : {}),
    maxPasses: options.maxPasses ?? 10,
    skipSchedules: true,
    catchupOnly: true,
    drain: { failedQueueKeys: new Set(), stop: { current: false } },
    ...(recoverStale ? { recoverStale: true } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

export async function ensureDefinitionsSynced(app: BackgroundHost): Promise<boolean> {
  const database = await app.database();
  if (syncedPlatforms.has(app.platform)) {
    const drift = await findBackgroundDefinitionDrift(database);
    if (drift) throw new Error(drift);
    return true;
  }
  if (!(await hasBackgroundDefinitionTables(database))) return false;
  await syncBackgroundDefinitions(database, { retireMissing: false });
  syncedPlatforms.add(app.platform);
  return true;
}

async function hasBackgroundDefinitionTables(database: Database): Promise<boolean> {
  try {
    await Promise.all([
      database
        .prepare("select 1 from queue_job_definitions limit 1")
        .first(),
      database
        .prepare("select 1 from schedule_definitions limit 1")
        .first(),
    ]);
    return true;
  } catch (error) {
    if (isMissingRelationError(error)) return false;
    throw error;
  }
}

