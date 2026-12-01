import { spawn } from "node:child_process";
import { mkdir, mkdtemp, open, chmod } from "node:fs/promises";
import { createConnection } from "node:net";
import { join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { openDatabase } from "@platform/database/index.ts";
import { readDatabaseDriver, readDatabaseFile } from "@platform/environment/read.ts";
import { runCacheCommand } from "../cache/run.ts";
import { pauseDevSuite } from "../dev/restart.ts";
import { loadTargetEnv, maintenanceEnvironment } from "../maintenance/environment.ts";
import { copyConfiguredDatabase } from "./copy.ts";
import { runLocalSync } from "./local-workflow.ts";
import { verifyLocalCopy } from "./verify-local.ts";

const usage = "Usage: npm run sync:local -- --yes (remote:standalone MySQL → local:standalone SQLite)";
const root = resolve(import.meta.dirname, "../../../..");
const ports = [3000, 3001];

function listening(port: number) {
  return new Promise<boolean>(resolve => {
    const socket = createConnection({ port });
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
    socket.setTimeout(500, () => { socket.destroy(); resolve(false); });
  });
}

async function resumeDev(logPath: string) {
  const log = await open(logPath, "a", 0o600);
  let startupError: Error | undefined;
  try {
    const child = spawn(process.execPath, [
      "--import", "./apps/sitenera/tests/register-alias.mjs",
      "apps/sitenera/scripts/dev/command.ts", "dev", "standalone",
    ], { cwd: root, detached: true, stdio: ["ignore", log.fd, log.fd] });
    child.once("error", error => { startupError = error; });
    child.once("exit", (code, signal) => { startupError = new Error(`process exited (${signal ?? code})`); });
    child.unref();
    for (let attempt = 0; attempt < 60; attempt++) {
      if (startupError) throw startupError;
      if ((await Promise.all(ports.map(listening))).every(Boolean)) {
        console.log(`Local development services restarted. Log: ${logPath}`);
        return;
      }
      await delay(500);
    }
    throw new Error("Timed out waiting for the local web and admin ports");
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}. Startup log: ${logPath}`, { cause: error });
  } finally {
    await log.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return;
  }
  if (args.length !== 1 || args[0] !== "--yes") throw new Error(usage);
  const config = await loadTargetEnv(root, "standalone");
  const local = maintenanceEnvironment("local:standalone", config);
  const remote = maintenanceEnvironment("remote:standalone", config);
  if (readDatabaseDriver(local.DATABASE_DRIVER) !== "sqlite") throw new Error("Local target must use SQLite");
  const path = resolve(root, readDatabaseFile(local) || "packages/platform/runtime/sqlite/default.sqlite");
  const backupRoot = join(root, "packages/platform/runtime/sync-backups");
  await mkdir(backupRoot, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(backupRoot, "local-"));
  const backupPath = join(directory, "before.sqlite");
  let release: (() => Promise<void>) | undefined;
  let restart = false;
  let interrupted: NodeJS.Signals | undefined;
  const interrupt = (signal: NodeJS.Signals) => { interrupted ??= signal; };
  const checkInterrupt = () => {
    if (interrupted) throw new Error(`Interrupted by ${interrupted}`);
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    await runLocalSync({
      async pause() {
        release = await pauseDevSuite(root, () => { restart = true; });
        if ((await Promise.all(ports.map(listening))).some(Boolean)) {
          throw new Error("Local web or admin is still listening. Stop unmanaged services before syncing");
        }
        console.log(restart ? "Local development services and scheduler stopped" : "Local development services were already stopped");
        checkInterrupt();
      },
      async backup() {
        const db = new DatabaseSync(path, { readOnly: true });
        try { await backup(db, backupPath); }
        finally { db.close(); }
        await chmod(backupPath, 0o600);
        const saved = new DatabaseSync(backupPath, { readOnly: true });
        try {
          if (saved.prepare("pragma quick_check").get()?.quick_check !== "ok") throw new Error("SQLite backup quick_check failed");
        } finally { saved.close(); }
        console.log(`SQLite backup: ${backupPath}`);
        checkInterrupt();
      },
      async sync() {
        await copyConfiguredDatabase(root, "standalone", remote, local, undefined, "full", "full");
        checkInterrupt();
      },
      async cache() {
        const result = await runCacheCommand({ action: "clear", deployment: "standalone", environment: local });
        console.log("Local cache cleared:", result);
        checkInterrupt();
      },
      async verify() {
        const opened = await openDatabase("standalone", remote);
        try { await verifyLocalCopy(opened.database, path); }
        finally { await opened.databases.close(); }
        checkInterrupt();
      },
      async resume() {
        try { await release?.(); }
        finally { if (restart) await resumeDev(join(directory, "dev.log")); }
      },
    });
    checkInterrupt();
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
