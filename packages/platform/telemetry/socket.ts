import { request } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import type { TelemetryEngine } from "./engine.ts";

export function openSocketTelemetry(socketPath: string): TelemetryEngine {
  async function call<T>(method: string, args: unknown[]): Promise<T> {
    const deadline = Date.now() + 15_000;
    while (true) {
      try {
        return await requestOnce<T>(method, args);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if ((code !== "ENOENT" && code !== "ECONNREFUSED") || Date.now() >= deadline) throw error;
        await wait(100);
      }
    }
  }

  function requestOnce<T>(method: string, args: unknown[]): Promise<T> {
    return new Promise((resolve, reject) => {
      const req = request(
        { socketPath, method: "POST", path: "/" + method },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("error", reject);
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            if (res.statusCode !== 200)
              return reject(
                new Error("Telemetry service returned " + res.statusCode),
              );
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString()) as T);
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      req.on("error", reject);
      req.setTimeout(30_000, () =>
        req.destroy(new Error("Telemetry service timed out")),
      );
      req.end(JSON.stringify(args));
    });
  }
  return {
    kind: "duckdb",
    accuracy: "exact",
    write: (dataset, points) => call("write", [dataset, points]),
    query: (dataset, query) => call("query", [dataset, query]),
    maintain: (datasets, now) => call("maintain", [datasets, now]),
    deleteIndex: (dataset, index) => call("deleteIndex", [dataset, index]),
    close: async () => {},
  };
}
