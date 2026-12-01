import { readBoundedInt } from "@platform/environment/read.ts";

const queueCapacity = 128;
const queueWaitMs = 12_000;

export function createDocumentAdmission(limit: number, queueSize = queueCapacity, waitMs = queueWaitMs) {
  let active = 0;
  const pending = new Set<() => void>();

  function enter() {
    active++;
    return () => {
      active--;
      pending.values().next().value?.();
    };
  }

  function acquire(signal: AbortSignal): Promise<(() => void) | undefined> {
    if (signal.aborted) return Promise.resolve(undefined);
    if (active < limit) return Promise.resolve(enter());
    if (pending.size >= queueSize) return Promise.resolve(undefined);

    return new Promise(resolve => {
      const remove = () => {
        pending.delete(admit);
        signal.removeEventListener("abort", discard);
        clearTimeout(timeout);
      };
      const discard = () => {
        remove();
        resolve(undefined);
      };
      const admit = () => {
        remove();
        resolve(enter());
      };
      const timeout = setTimeout(discard, waitMs);
      pending.add(admit);
      signal.addEventListener("abort", discard, { once: true });
    });
  }

  return async function run(signal: AbortSignal, render: () => Promise<Response>) {
    const release = await acquire(signal);
    if (signal.aborted || !release) {
      release?.();
      return new Response("Document rendering capacity is temporarily full", {
        status: 503, headers: { "cache-control": "no-store", "retry-after": "1" },
      });
    }
    try {
      const response = await render();
      if (response.body) return releaseOnBody(response, response.body.getReader(), signal, release);
      release();
      return response;
    } catch (error) {
      release();
      throw error;
    }
  };
}

function releaseOnBody(response: Response, reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal, release: () => void) {
  let abort: () => void;
  let finished = false;
  let stopping: Promise<void> | undefined;
  const finish = () => {
    if (finished) return;
    finished = true;
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
    release();
  };
  const cancel = (reason: unknown) => stopping ??= reader.cancel(reason).finally(finish);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      abort = () => {
        if (finished || stopping) return;
        controller.error(signal.reason);
        void cancel(signal.reason).catch(() => undefined);
      };
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    },
    async pull(controller) {
      try {
        const result = await reader.read();
        if (stopping) return;
        if (!result.done) {
          controller.enqueue(result.value);
          return;
        }
        finish();
        controller.close();
      } catch (error) {
        if (stopping) return;
        finish();
        throw error;
      }
    },
    cancel,
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

const nodeAdmissionKey = Symbol.for("sitenera.nodeDocumentAdmission");
const state = globalThis as typeof globalThis & { [nodeAdmissionKey]?: ReturnType<typeof createDocumentAdmission> };

export function configureNodeDocumentAdmission(value: unknown, queueValue?: unknown) {
  const limit = readBoundedInt(value, "CMS_NODE_RENDER_CONCURRENCY", { min: 0, max: 64, fallback: 1 });
  const queueSize = readBoundedInt(queueValue, "CMS_NODE_RENDER_QUEUE_SIZE", { min: 0, max: 1024, fallback: queueCapacity });
  state[nodeAdmissionKey] = limit > 0 ? createDocumentAdmission(limit, queueSize) : undefined;
}

export function admitNodeDocument(signal: AbortSignal, render: () => Promise<Response>) {
  const admit = state[nodeAdmissionKey];
  return admit ? admit(signal, render) : render();
}
