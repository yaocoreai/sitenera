import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BackgroundHost } from "@service/common/queue/open.ts";
import type { BackgroundRuntime } from "@service/common/queue/runtime.ts";
import { startBackgroundWorkerLoop } from "@sitenera/service/background.ts";

function worker(
  database: () => Promise<never>,
  closed: { count: number },
  environment: Readonly<Record<string, unknown>> = { SERVICE_ROLE: "worker" },
) {
  const app = {
    platform: {
      deployment: "standalone",
      mode: "production",
      environment,
      appName: "sitenera",
    },
    configuration: { allowedOrigins: [] },
    secrets: {},
    database,
  } satisfies BackgroundHost;
  const runtime = {
    async startConsumers() {},
    async close() {
      closed.count += 1;
    },
  } as BackgroundRuntime;
  return { app, runtime };
}

describe("background tick rejection", () => {
  it("does not leave the finally promise unhandled", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => {
      unhandled.push(error);
    };
    process.on("unhandledRejection", onUnhandled);
    const closed = { count: 0 };
    let reads = 0;
    const { app, runtime } = worker(async () => {
      reads += 1;
      throw new Error("database unavailable");
    }, closed);
    try {
      const controller = await startBackgroundWorkerLoop(app, runtime, {
        heartbeatIntervalMs: 60_000,
        syncDefinitions: false,
        onError() {},
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(unhandled, []);
      assert.equal(reads, 1);
      assert.equal(closed.count, 0);
      await controller.stop();
      assert.equal(closed.count, 1);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("stops the loop when the Vite module runner is already closed", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => {
      unhandled.push(error);
    };
    process.on("unhandledRejection", onUnhandled);
    const closed = { count: 0 };
    let reads = 0;
    const { app, runtime } = worker(async () => {
      reads += 1;
      throw new Error("Vite module runner has been closed.");
    }, closed);
    try {
      await startBackgroundWorkerLoop(app, runtime, {
        heartbeatIntervalMs: 20,
        syncDefinitions: false,
        onError() {},
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.deepEqual(unhandled, []);
      assert.equal(reads, 1);
      assert.equal(closed.count, 1);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("stops the previous loop when the same environment starts another", async () => {
    const environment = { SERVICE_ROLE: "worker" };
    const firstClosed = { count: 0 };
    const secondClosed = { count: 0 };
    const first = worker(async () => {
      throw new Error("database unavailable");
    }, firstClosed, environment);
    const second = worker(async () => {
      throw new Error("database unavailable");
    }, secondClosed, environment);
    const firstController = await startBackgroundWorkerLoop(first.app, first.runtime, {
      heartbeatIntervalMs: 60_000,
      syncDefinitions: false,
      onError() {},
    });
    const secondController = await startBackgroundWorkerLoop(second.app, second.runtime, {
      heartbeatIntervalMs: 60_000,
      syncDefinitions: false,
      onError() {},
    });
    assert.equal(firstClosed.count, 1);
    assert.equal(secondClosed.count, 0);
    await secondController.stop();
    assert.equal(secondClosed.count, 1);
    await firstController.stop();
    assert.equal(firstClosed.count, 1);
  });
});
