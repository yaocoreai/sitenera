import { createServer } from "node:http";
import { chmod, lstat, unlink } from "node:fs/promises";
import { openDuckDBTelemetry } from "../../../packages/platform/telemetry/duckdb.ts";
import { defineTelemetryDataset } from "../../../packages/platform/telemetry/definition.ts";

const socket = process.env.TELEMETRY_DUCKDB_SOCKET;
const {
  TELEMETRY_DUCKDB_MEMORY_LIMIT: memoryLimit,
  TELEMETRY_DUCKDB_THREADS: threads,
  TELEMETRY_DUCKDB_MAX_TEMP_SIZE: maxTempSize,
} = process.env;
const engine = await openDuckDBTelemetry(process.env.TELEMETRY_DUCKDB_PATH, {
  ...(memoryLimit ? { memory_limit: memoryLimit } : {}),
  ...(threads ? { threads } : {}),
  ...(maxTempSize ? { max_temp_directory_size: maxTempSize } : {}),
});
const methods = {
  write: (dataset, points) =>
    engine.write(
      defineTelemetryDataset(dataset),
      points.map((p) => ({ ...p, timestamp: new Date(p.timestamp) })),
    ),
  query: (dataset, query) =>
    engine.query(defineTelemetryDataset(dataset), query),
  maintain: (datasets, now) =>
    engine.maintain(datasets.map(defineTelemetryDataset), new Date(now)),
  deleteIndex: (dataset, index) =>
    engine.deleteIndex(defineTelemetryDataset(dataset), index),
};
const server = createServer(async (req, res) => {
  const method = req.url.slice(1);
  if (req.method !== "POST" || !Object.hasOwn(methods, method))
    return res.writeHead(404).end();
  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) return res.writeHead(413).end();
      chunks.push(chunk);
    }
    const args = JSON.parse(Buffer.concat(chunks).toString());
    const result = await methods[method](...args);
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(result ?? null));
  } catch (error) {
    console.error("Telemetry request failed", method, error.message);
    res.writeHead(500).end();
  }
});
const stale = await lstat(socket).catch((error) => {
  if (error.code !== "ENOENT") throw error;
});
if (stale && !stale.isSocket())
  throw new Error("Telemetry socket path is occupied");
if (stale) await unlink(socket);
server.listen(socket, async () => {
  await chmod(socket, 0o600);
});
process.on("SIGTERM", () =>
  server.close(async () => {
    await engine.close();
  }),
);
