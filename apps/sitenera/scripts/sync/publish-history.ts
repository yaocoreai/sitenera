import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { DuckDBInstance } from "@duckdb/node-api";
import type { ObjectStorage } from "@platform/storage/contracts.ts";
import { openS3Storage } from "@platform/storage/s3.ts";
import { telemetryDatasetName } from "@platform/telemetry/definition.ts";
import { siteTrafficDataset } from "@service/features/analytics/dataset.ts";

const pageSize = 50;

export async function publishAnalyticsHistory(snapshot: string, storageConfig: string) {
  const env = parseEnv(await readFile(storageConfig, "utf8"));
  if (env.S3_BUCKET !== "sitenera-telemetry-history" || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY ||
      !env.S3_ENDPOINT ||
      !/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com\/?$/.test(env.S3_ENDPOINT)) {
    throw new Error("Expected the dedicated sitenera-telemetry-history Cloudflare R2 bucket");
  }
  const storage = openS3Storage(env, "standalone");
  try {
    return await publishArchivePages(snapshot, storage);
  } finally {
    await storage.close?.();
  }
}

export async function publishArchivePages(snapshot: string, storage: Pick<ObjectStorage, "get" | "put">) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(snapshot)) hash.update(chunk);
  const revision = hash.digest("hex");
  const upload = async (key: string, value: unknown) => {
    const payload = JSON.stringify(value);
    await storage.put(key, payload, { contentType: "application/json" });
    const fetched = await storage.get(key);
    if (!fetched?.body || await new Response(fetched.body).text() !== payload) {
      throw new Error(`Analytics history object verification failed: ${key}`);
    }
  };
  const instance = await DuckDBInstance.create(snapshot, { access_mode: "READ_ONLY" });
  try {
    const connection = await instance.connect();
    try {
      const dataset = siteTrafficDataset;
      const table = telemetryDatasetName(dataset);
      const fields = [
        "CAST(ts AS VARCHAR) AS timestamp",
        `index1 AS "${dataset.index}"`,
        ...dataset.strings.map((field, index) => `blob${index + 1} AS "${field}"`),
        ...dataset.numbers.map((field, index) => `double${index + 1} AS "${field}"`),
      ];
      const totals = await connection.runAndReadAll(`SELECT count(*) AS total FROM "${table}"`);
      const expected = Number(totals.getRowObjectsJson()[0]?.total);
      if (!Number.isSafeInteger(expected)) throw new Error("Invalid archive row count");
      const result = await connection.stream(`SELECT ${fields.join(", ")} FROM "${table}" ORDER BY ts, rowid`);
      const days: Record<string, number> = {};
      let day = "";
      let rows: Record<string, unknown>[] = [];
      let count = 0;
      const pending: { key: string; rows: Record<string, unknown>[] }[] = [];
      const publishBatch = async () => {
        const results = await Promise.allSettled(pending.splice(0).map(page => upload(page.key, page.rows)));
        const failure = results.find(result => result.status === "rejected");
        if (failure) throw failure.reason;
      };
      const flush = async () => {
        if (!rows.length) return;
        const page = (days[day] ?? 0) + 1;
        pending.push({ key: `site-traffic/${revision}/${day}/${page}.json`, rows });
        days[day] = page;
        rows = [];
        if (pending.length === 8) await publishBatch();
      };
      try {
        for await (const batch of result.yieldRowObjectJson()) {
          for (const row of batch) {
            const next = String(row.timestamp).slice(0, 10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) throw new Error("Invalid archive event date");
            if (next !== day || rows.length === pageSize) await flush();
            day = next;
            rows.push(row);
            count++;
          }
        }
        await flush();
        await publishBatch();
      } finally {
        result.closeSync();
      }
      if (count !== expected) throw new Error(`Archive row count differs: expected ${expected}, exported ${count}`);
      await upload("site-traffic/manifest.json", { revision, days, count });
      return { revision, days: Object.keys(days).length, count };
    } finally {
      connection.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}

export async function publishArchiveCountries(
  snapshot: string,
  cutover: Date,
  storage: Pick<ObjectStorage, "get" | "put">,
) {
  const { countryHistoryKey } = await import("@service/features/analytics/history-countries.ts");
  const liveFrom = cutover.getTime();
  if (!Number.isFinite(liveFrom)) throw new Error("Invalid telemetry cutover timestamp");
  const instance = await DuckDBInstance.create(snapshot, { access_mode: "READ_ONLY" });
  try {
    const connection = await instance.connect();
    try {
      const dataset = siteTrafficDataset;
      const column = (name: string) => `blob${dataset.strings.indexOf(name) + 1}`;
      const table = telemetryDatasetName(dataset);
      const result = await connection.runAndReadAll(`
        WITH pageviews AS (
          SELECT min(ts) AS ts, coalesce(nullif(${column("country")}, ''), 'unknown') AS country
          FROM "${table}"
          WHERE index1 = 'site' AND ${column("event")} = 'page_view'
          GROUP BY country, ${column("pageviewId")}
        )
        SELECT epoch_ms(ts) AS timestamp, country, count(*) AS count
        FROM pageviews GROUP BY timestamp, country ORDER BY timestamp, country
      `);
      const rows = result.getRowObjectsJson();
      const views = rows.map(row => [Number(row.timestamp), String(row.country), Number(row.count)] as const);
      if (views.some(([timestamp]) => timestamp >= liveFrom)) {
        throw new Error("DuckDB history overlaps the configured live telemetry period");
      }
      const payload = JSON.stringify({ liveFrom, views });
      await storage.put(countryHistoryKey, payload, { contentType: "application/json" });
      const fetched = await storage.get(countryHistoryKey);
      if (!fetched?.body || await new Response(fetched.body).text() !== payload) {
        throw new Error("Country archive readback differs");
      }
      return { pageviews: views.reduce((sum, row) => sum + row[2], 0), countries: new Set(views.map(row => row[1])).size };
    } finally {
      connection.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}
