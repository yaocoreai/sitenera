import { readWorkersQueueConcurrency } from "@platform/environment/read.ts";
import { detailText, errorText, log } from "@platform/log/index.ts";
import {
  openBackgroundRuntime,
  type BackgroundHost,
} from "@service/common/queue/open.ts";
import {
  ensureDefinitionsSynced,
  backgroundHeartbeatLockTtlMs,
  createBackgroundDrainControl,
  exhaustBackgroundBacklog,
} from "@sitenera/service/background.ts";
import { BACKGROUND_HEARTBEAT_MS } from "@platform/queue/timing.ts";
import { isWorkersPlatformLimitError } from "@service/common/queue/persistence.ts";
import {
  findBackgroundDefinitionDrift,
  isBackgroundDefinitionDrift,
  isMissingRelationError,
} from "@service/common/schedule/sync.ts";
import type { Coordination } from "@platform/capability/contracts.ts";
import type { BackgroundCycleResult } from "@service/common/schedule/contracts.ts";
import {
  settleWorkersQueueMessage,
  type WorkersQueueMessage,
} from "@platform/queue/delivery.ts";

export type WorkersQueueBatch = Readonly<{
  queue?: string;
  messages: readonly WorkersQueueMessage[];
}>;

export type WorkersScheduledController = Readonly<{
  scheduledTime?: number;
  cron?: string;
}>;

export async function consumeWorkersQueueBatch(
  batch: WorkersQueueBatch,
  app: BackgroundHost,
  options: Readonly<{
    signal?: AbortSignal;
    onError?: (error: unknown) => void;
  }> = {},
): Promise<Readonly<{ processed: number; retried: number; deadLettered: number }>> {
  const messages = batch.messages;
  if (!messages.length) {
    return { processed: 0, retried: 0, deadLettered: 0 };
  }
  const startedAt = performance.now();
  const concurrency = readWorkersQueueConcurrency(
    app.platform.environment.QUEUE_WORKERS_CONCURRENCY,
  );
  const runtime = await openBackgroundRuntime(app);
  const onError = options.onError ?? ((error: unknown) => {
    log.error({ module: "queue", feature: "workers-consume", message: batch.queue, error: errorText(error) });
  });
  let cursor = 0;
  let processed = 0;
  let retried = 0;
  let deadLettered = 0;

  const workerCount = Math.min(concurrency ?? messages.length, messages.length);
  const consume = workerCount > 1 ? runtime.createBatchConsumer() : runtime.consume;
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < messages.length) {
        const message = messages[cursor];
        cursor += 1;
        if (!message) break;
        if (options.signal?.aborted) {
          message.retry();
          retried += 1;
          continue;
        }
        const attempt =
          typeof message.attempts === "number" &&
          Number.isSafeInteger(message.attempts) &&
          message.attempts >= 1
            ? message.attempts
            : 1;
        try {
          const outcome = await consume(message.body, {
            attempt,
            ...(options.signal ? { signal: options.signal } : {}),
          });
          await settleWorkersQueueMessage({
            message,
            body: message.body,
            outcome,
            bindings: app.platform.environment,
          });
          if (outcome.status === "retry") retried += 1;
          else if (outcome.status === "dead-letter") deadLettered += 1;
          else processed += 1;
        } catch (error) {
          onError(error);
          message.retry();
          retried += 1;
        }
      }
    }),
  );

  const result = { processed, retried, deadLettered };
  const durationMs = Math.round(performance.now() - startedAt);
  if (retried || deadLettered || durationMs >= BACKGROUND_HEARTBEAT_MS) {
    log.warn({
      module: "queue",
      feature: "workers-batch",
      message: detailText({ queue: batch.queue ?? null, size: messages.length, concurrency: workerCount, durationMs, ...result }),
    });
  }
  return result;
}

export async function runWorkersScheduled(
  controller: WorkersScheduledController,
  app: BackgroundHost,
  options: Readonly<{
    maxPasses?: number;
    signal?: AbortSignal;
    lockTtlMs?: number;
    liveQueueClock?: boolean;
  }> = {},
): Promise<BackgroundCycleResult> {
  let coordination: Coordination | undefined;
  const ttlMs =
    options.lockTtlMs ?? backgroundHeartbeatLockTtlMs(BACKGROUND_HEARTBEAT_MS);
  let claimedAt = Date.now();
  const scheduleThrough =
    typeof controller.scheduledTime === "number" &&
    Number.isFinite(controller.scheduledTime)
      ? new Date(controller.scheduledTime).toISOString()
      : new Date().toISOString();
  const clock = options.liveQueueClock ? { scheduleThrough } : { now: scheduleThrough };
  const platformLimit = (phase: string, error: unknown) => reportWorkersCycleSkip(phase, "platform_limit", clock, error);
  try {
    if (await readWorkersDefinitionDrift(app)) {
      return runWorkersCatchupOrEmpty(app, clock, options, false);
    }
  } catch (error) {
    if (isWorkersPlatformLimitError(error)) return platformLimit("definition-drift-check", error);
    throw error;
  }
  if (typeof app.coordination === "function") {
    coordination = (await app.coordination()) as Coordination;
    const attemptAt = Date.now();
    const claimed = await coordination.claim(
      "background:heartbeat",
      ttlMs,
    );
    if (!claimed) {
      return runWorkersCatchupOrEmpty(app, clock, options, true);
    }
    claimedAt = attemptAt;
  }
  try {
    if (!(await ensureDefinitionsSynced(app))) {
      return reportWorkersCycleSkip("definition-sync", "missing_relation", clock);
    }
  } catch (error) {
    if (isBackgroundDefinitionDrift(error) || isWorkersPlatformLimitError(error)) {
      return isWorkersPlatformLimitError(error)
        ? platformLimit("definition-sync", error)
        : reportWorkersCycleSkip("definition-sync", "definition_drift", clock, error);
    }
    throw error;
  }
  const runtime = await openBackgroundRuntime(app);
  const drain = createBackgroundDrainControl(claimedAt, ttlMs);
  const due = {
    ...clock,
    maxPasses: options.maxPasses ?? 5,
    drain,
    ...(options.signal ? { signal: options.signal } : {}),
  };
  let initial: BackgroundCycleResult;
  try {
    initial = await runtime.schedule.runDue(due);
  } catch (error) {
    if (isWorkersPlatformLimitError(error)) return platformLimit("schedule-cycle", error);
    throw error;
  }
  return exhaustBackgroundBacklog(
    initial,
    async () => {
      if (drain.stop.current || Date.now() >= (drain.drainUntilMs ?? Number.POSITIVE_INFINITY)) {
        return undefined;
      }
      try {
        return await runtime.schedule.runDue({
          ...due,
          skipSchedules: true,
          catchupOnly: true,
        });
      } catch (error) {
        if (!isWorkersPlatformLimitError(error)) throw error;
        return platformLimit("catchup-pass", error);
      }
    },
    options.signal,
    drain.stop,
  );
}

async function readWorkersDefinitionDrift(app: BackgroundHost): Promise<string | undefined> {
  try {
    return await findBackgroundDefinitionDrift(await app.database());
  } catch (error) {
    if (isBackgroundDefinitionDrift(error)) return error.message;
    throw error;
  }
}

async function runWorkersCatchupOrEmpty(
  app: BackgroundHost,
  clock: Readonly<{ now?: string; scheduleThrough?: string }>,
  options: Readonly<{ maxPasses?: number; signal?: AbortSignal }>,
  recoverStale: boolean,
): Promise<BackgroundCycleResult> {
  let runtime: Awaited<ReturnType<typeof openBackgroundRuntime>>;
  try {
    runtime = await openBackgroundRuntime(app);
  } catch (error) {
    return reportWorkersCycleSkip("catchup-runtime-open", "runtime_open_failed", clock, error);
  }
  try {
    const shouldRecoverStale = recoverStale && !(await readWorkersDefinitionDrift(app));
    return await runtime.schedule.runDue({
      ...clock,
      maxPasses: options.maxPasses ?? 5,
      skipSchedules: true,
      catchupOnly: true,
      drain: { failedQueueKeys: new Set(), stop: { current: false } },
      ...(shouldRecoverStale ? { recoverStale: true } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    if (isMissingRelationError(error)) return reportWorkersCycleSkip("catchup", "missing_relation", clock, error);
    if (isWorkersPlatformLimitError(error)) return reportWorkersCycleSkip("catchup", "platform_limit", clock, error);
    throw error;
  }
}

function reportWorkersCycleSkip(phase: string, reason: string, clock: Readonly<{ now?: string; scheduleThrough?: string }>, error?: unknown): BackgroundCycleResult {
  log.warn({
    module: "schedule",
    feature: "workers-cycle-skipped",
    message: detailText({ phase, reason, scheduledAt: clock.scheduleThrough ?? clock.now }),
    ...(error === undefined ? {} : { error }),
  });
  return {
    backlogUnavailable: true,
    schedulesClaimed: 0,
    schedulesDispatched: 0,
    schedulesFailed: 0,
    schedulesOverdue: 0,
    eventsRecovered: 0,
    eventsDispatched: 0,
    eventsDispatchFailed: 0,
    eventsReady: 0,
    queueRecovered: 0,
    queueDispatched: 0,
    queueDispatchFailed: 0,
    queueReady: 0,
    queueOldestReadyAt: null,
    jobsCleaned: 0,
    eventsCleaned: 0,
    schedulesCleaned: 0,
  };
}
