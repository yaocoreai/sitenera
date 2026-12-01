import { mkdir, rmdir } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { readCloudflareConfig } from "../maintenance/environment.ts";
import { stripJsoncComments } from "../jsonc.ts";
import { archiveDuckDB } from "./duckdb-archive.ts";
import { formatSummary, prepareSync } from "./run.ts";

const root = resolve(import.meta.dirname, "../../../..");
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    yes: { type: "boolean" },
    "both-read-only": { type: "boolean" },
    "bindings-verified": { type: "boolean" },
    "interval-seconds": { type: "string", default: "300" },
    duckdb: { type: "string" },
    archive: { type: "string" },
    "history-env": { type: "string" },
  },
});
const [phase] = positionals;
const {
  CUTOVER_SOURCE_ORIGIN,
  CUTOVER_TARGET_ORIGIN,
  CUTOVER_WORKER_NAME,
  CUTOVER_D1_ID,
  CUTOVER_R2_BUCKET,
} = process.env;
const hasArchive = Boolean(values.duckdb && values.archive);

async function run() {
  if (positionals.length !== 1 || !["inspect", "initial", "follow", "final", "verify", "archive", "publish-history"].includes(phase)) {
    throw new Error("Usage: npm run sync:cloudflare-cutover -- inspect|initial|follow|final|verify|archive|publish-history");
  }
  if (phase === "publish-history") {
    if (!values.yes || !values.archive || !values["history-env"] || values.duckdb) {
      throw new Error("Publishing requires --yes, --archive and --history-env");
    }
    const { publishAnalyticsHistory } = await import("./publish-history.ts");
    console.log(await publishAnalyticsHistory(values.archive, values["history-env"]));
    return;
  }
  if (values["history-env"]) throw new Error("--history-env is only for publish-history");
  if (Boolean(values.duckdb) !== Boolean(values.archive)) throw new Error("Pass both --duckdb and --archive");
  if (phase === "archive") {
    if (!values.yes || !hasArchive) throw new Error("Archive requires --yes, --duckdb and --archive");
    console.log(await archiveDuckDB(values.duckdb!, values.archive!));
    return;
  }
  if (phase !== "inspect" && !values["bindings-verified"]) {
    throw new Error("Verify the deployed target Worker D1 and R2 bindings before passing --bindings-verified");
  }
  if (phase !== "inspect" && phase !== "verify" && !values.yes) throw new Error("Pass --yes to authorize writes to the configured target");
  if (!CUTOVER_SOURCE_ORIGIN || !CUTOVER_TARGET_ORIGIN || !CUTOVER_WORKER_NAME || !CUTOVER_D1_ID || !CUTOVER_R2_BUCKET) {
    throw new Error("Set CUTOVER_SOURCE_ORIGIN, CUTOVER_TARGET_ORIGIN, CUTOVER_WORKER_NAME, CUTOVER_D1_ID and CUTOVER_R2_BUCKET");
  }
  const config = JSON.parse(stripJsoncComments(await readCloudflareConfig(root, { requirePrivate: true }))).env?.cloudflare;
  const d1 = config?.d1_databases?.find((item: { binding: string }) => item.binding === "DB");
  const bucket = config?.r2_buckets?.find((item: { binding: string }) => item.binding === "STORAGE");
  if (config?.name !== CUTOVER_WORKER_NAME ||
      d1?.database_id !== CUTOVER_D1_ID ||
      bucket?.bucket_name !== CUTOVER_R2_BUCKET) {
    throw new Error("Target Worker, D1 or R2 does not match the approved cutover configuration");
  }
  if ((phase === "final" || phase === "verify") && !values["both-read-only"]) {
    throw new Error("Freeze both sites and their background writers before passing --both-read-only");
  }
  if (phase === "final" && !hasArchive) throw new Error("Final sync requires --duckdb and --archive");
  if (phase !== "final" && hasArchive) throw new Error("Use the archive or final phase for DuckDB");
  const interval = Number(values["interval-seconds"]);
  if (!Number.isSafeInteger(interval) || interval < 30 || interval > 86_400) {
    throw new Error("Interval must be an integer from 30 to 86400 seconds");
  }

  const lock = resolve(root, "packages/platform/runtime/.sync-cloudflare-cutover");
  await mkdir(resolve(lock, ".."), { recursive: true });
  await mkdir(lock);
  const stop = new AbortController();
  const stopAfterRound = () => stop.abort();
  process.once("SIGINT", stopAfterRound);
  process.once("SIGTERM", stopAfterRound);
  let failures = 0;
  try {
    do {
      try {
        await syncRound();
        failures = 0;
      } catch (error) {
        failures++;
        if (phase !== "follow" || failures >= 3 || stop.signal.aborted) throw error;
        console.error(`Sync round failed (${failures}/3):`, error instanceof Error ? error.message : String(error));
      }
      if (phase === "follow" && !stop.signal.aborted) {
        await wait(interval * 1000, undefined, { signal: stop.signal }).catch(error => {
          if (!stop.signal.aborted) throw error;
        });
      }
    } while (phase === "follow" && !stop.signal.aborted);
  } finally {
    process.off("SIGINT", stopAfterRound);
    process.off("SIGTERM", stopAfterRound);
    await rmdir(lock);
  }
}

async function syncRound() {
  const session = await prepareSync({
    root,
    source: "remote:standalone",
    target: "remote:cloudflare",
    options: ["database"],
    mode: phase === "follow" || phase === "inspect" ? "incremental" : "full",
    directCloudflareTarget: true,
    createMissingCmsTables: phase === "initial" || phase === "inspect",
    verifySharedFiles: true,
    expectedOrigins: [CUTOVER_SOURCE_ORIGIN!, CUTOVER_TARGET_ORIGIN!],
  });
  try {
    const [source] = session.summary.pings;
    if (source?.deployment !== "container" ||
        session.summary.skippedDatabases.some(side => side.names.length > 0)) {
      throw new Error("Expected container source and only the default database");
    }
    console.log(formatSummary(session.summary));
    if (phase !== "follow" && phase !== "verify") await session.verifySharedFiles();
    if (phase === "final") console.log(await archiveDuckDB(values.duckdb!, values.archive!));
    if (phase === "initial" || phase === "follow" || phase === "final") await session.execute();
    if (phase === "verify" || phase === "final") {
      await session.verify();
      await session.verifySharedFiles();
    }
  } finally {
    await session.close();
  }
}

try {
  await run();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
