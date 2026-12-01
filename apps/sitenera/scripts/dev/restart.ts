import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { createConnection, createServer, type Server } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const devTarget = "(?:standalone|container|cloudflare)";
const supervisorCommand = new RegExp(
  `(?:^|/)node --import \\./apps/sitenera/tests/register-alias\\.mjs apps/sitenera/scripts/dev/command\\.ts dev ${devTarget}$`,
);
const serviceCommand = new RegExp(
  `(?:^|/)node (?:--import \\./apps/sitenera/tests/register-alias\\.mjs apps/sitenera/scripts/s3\\.ts|apps/admin/scripts/dev\\.mjs ${devTarget}|node_modules/astro/bin/astro\\.mjs dev --root apps/sitenera --mode ${devTarget})$`,
);

export async function replaceDevSuite(root: string, stop: () => void) {
  const path = controlPath(root);
  const server = createServer((socket) => {
    socket.on("error", () => {});
    stop();
  });

  for (;;) {
    try {
      await listen(server, path);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
      await stopPreviousSuite(path, true);
    }
  }
  server.unref();
  process.once("exit", () => server.close());

  await stopPreviousAstroDevServer(root);
  await stopOrphanedDevProcesses(root);
}

export async function stopPreviousDevSuite(root: string) {
  await stopPreviousSuite(controlPath(root), true);
}

async function stopPreviousAstroDevServer(root: string) {
  const astroRoot = join(root, "apps/sitenera");
  const astroLock = join(astroRoot, ".astro/dev.json");
  if (!existsSync(astroLock)) return;
  checkAstroStopPermission(astroLock);
  const { stdout } = await run(process.execPath, [
    join(root, "node_modules/astro/bin/astro.mjs"), "dev", "stop", "--root", astroRoot,
  ], { cwd: root, timeout: 15_000 });
  if (stdout.includes("Stopped dev server")) process.stdout.write(stdout);
}

function checkAstroStopPermission(path: string) {
  let lock: { pid?: unknown } | null;
  try {
    lock = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const pid = lock?.pid;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1) return;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
    throw new Error(`Cannot stop the previous Astro development server (PID ${pid}): ${String(error)}`);
  }
}

function controlPath(root: string): string {
  const key = createHash("sha256").update(realpathSync(root)).digest("hex").slice(0, 20);
  if (process.platform === "win32") return `\\\\.\\pipe\\sitenera-dev-${key}`;
  const directory = join(tmpdir(), `sitenera-${userInfo().uid}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return join(directory, `${key}.sock`);
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(path);
  });
}

async function stopPreviousSuite(path: string, forceOnTimeout = false) {
  const previous = socketIdentity(path);
  const timeout = new Error("Previous development suite did not stop");
  try {
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection(path);
      socket.once("close", () => resolve());
      socket.once("data", () => socket.destroy(new Error("Local synchronization is in progress")));
      socket.once("error", reject);
      socket.setTimeout(10_000, () => socket.destroy(timeout));
    });
  } catch (error) {
    if (error === timeout && forceOnTimeout && previous !== undefined) {
      return forceStopPreviousSuite(path, previous);
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return false;
    if (code !== "ECONNREFUSED") throw error;
    if (previous !== undefined) unlinkControlSocket(path, previous);
    return false;
  }
  return true;
}

function unlinkControlSocket(path: string, identity: string) {
  if (socketIdentity(path) !== identity) return;
  try {
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function forceStopPreviousSuite(path: string, identity: string) {
  try {
    if (socketIdentity(path) !== identity) return false;
    const owners = await unixSocketOwners(path);
    const processes = await listProcesses();
    if (socketIdentity(path) !== identity) return false;
    const supervisor = processes.find(entry => owners.has(entry.pid) && supervisorCommand.test(entry.command));
    if (owners.size !== 1 || !supervisor) {
      throw new Error("The control socket owner could not be verified as this workspace's development supervisor");
    }

    const children = processes.filter(entry =>
      entry.parent === supervisor.pid && entry.group === entry.pid && serviceCommand.test(entry.command));
    const groups = new Set(children.map(entry => entry.group));
    const stillOwnsSocket = (await unixSocketOwners(path, supervisor.pid)).has(supervisor.pid);
    if (socketIdentity(path) !== identity) return false;
    if (!stillOwnsSocket) throw new Error("The development supervisor no longer owns the control socket");

    signalIfRunning(supervisor.pid, "SIGKILL");
    for (const group of groups) signalIfRunning(-group, "SIGKILL");

    const deadline = Date.now() + 1_500;
    for (;;) {
      const living = (await listProcesses()).some(entry =>
        entry.pid === supervisor.pid || groups.has(entry.group));
      if (!living) break;
      if (Date.now() >= deadline) throw new Error("The development processes are still running after SIGKILL");
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    unlinkControlSocket(path, identity);
    process.stdout.write(`Force-stopped previous development suite (PID ${supervisor.pid})\n`);
    return true;
  } catch (error) {
    throw new Error(`Previous development suite did not stop: ${(error as Error).message}`, { cause: error });
  }
}

async function unixSocketOwners(path: string, processId?: number) {
  const args = ["-nP", "-U", "-Fpn"];
  if (processId !== undefined) args.push("-a", "-p", String(processId));
  let stdout: string;
  try {
    ({ stdout } = await run("lsof", args, { timeout: 3_000 }));
  } catch (error) {
    if ((error as { code?: number }).code === 1) return new Set<number>();
    throw error;
  }
  const owners = new Set<number>();
  let pid = 0;
  for (const field of stdout.split("\n")) {
    if (field.startsWith("p")) pid = Number(field.slice(1));
    if (pid > 1 && (field === `n${path}` || field.startsWith(`n${path} type=`))) owners.add(pid);
  }
  return owners;
}

async function listProcesses() {
  const { stdout } = await run("ps", [
    "-axww", "-o", "pid=,ppid=,pgid=,uid=,state=,lstart=,command=",
  ], { timeout: 3_000, env: { ...process.env, LC_ALL: "C" } });
  const uid = String(userInfo().uid);
  return stdout.split("\n").flatMap(line => {
    const fields = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.+)$/);
    if (!fields) return [];
    const [, pid, parent, group, owner, state, startedAt, command] = fields;
    if (owner !== uid || state.startsWith("Z")) return [];
    return [{ pid: Number(pid), parent: Number(parent), group: Number(group), startedAt, command }];
  });
}

function signalIfRunning(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

export async function pauseDevSuite(root: string, onPaused: () => void) {
  const path = controlPath(root);
  if (await stopPreviousSuite(path)) onPaused();
  const server = createServer(socket => {
    socket.on("error", () => {});
    socket.end("Local synchronization is in progress\n");
  });
  await listen(server, path);
  return () => new Promise<void>((resolve, reject) =>
    server.close(error => error ? reject(error) : resolve()));
}

function socketIdentity(path: string): string | undefined {
  if (process.platform === "win32") return undefined;
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (stat && !stat.isSocket()) throw new Error(`Development control path is not a socket: ${path}`);
  return stat && `${stat.dev}:${stat.ino}`;
}

async function stopOrphanedDevProcesses(root: string) {
  if (process.platform === "win32") return;
  const rootPath = realpathSync(root);
  const pids = new Set<number>();
  for (const port of [3000, 3001, 3002]) {
    let output: string;
    try {
      ({ stdout: output } = await run("lsof", [
        "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t",
      ]));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        process.stderr.write("Skipped stale development service cleanup because lsof is unavailable\n");
        return;
      }
      if ((error as { code?: number }).code === 1) continue;
      throw error;
    }
    for (const value of output.trim().split(/\s+/)) {
      const pid = Number(value);
      if (Number.isSafeInteger(pid) && pid > 1) pids.add(pid);
    }
  }

  for (const pid of pids) {
    let output: string;
    try {
      ({ stdout: output } = await run("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]));
    } catch (error) {
      if ((error as { code?: number }).code === 1) continue;
      throw error;
    }
    const cwd = output.split("\n").find(line => line.startsWith("n"))?.slice(1);
    if (!cwd) continue;
    try {
      if (realpathSync(cwd) !== rootPath) continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const entry = (await listProcesses()).find(entry =>
      entry.pid === pid && entry.parent === 1 && serviceCommand.test(entry.command));
    if (!entry) continue;
    await stopProcess(entry);
  }
}

async function stopProcess({ pid, startedAt, command }: Awaited<ReturnType<typeof listProcesses>>[number]) {
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      throw new Error(`Cannot stop previous local development service (PID ${pid}): permission denied`);
    }
    throw error;
  }
  const deadline = Date.now() + 1_500;
  while (Date.now() < deadline && processExists(pid)) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (!processExists(pid)) {
    process.stdout.write(`Stopped previous local development service (PID ${pid})\n`);
    return;
  }
  const sameProcess = (await listProcesses()).some(entry =>
    entry.pid === pid && entry.startedAt === startedAt && entry.command === command);
  if (!sameProcess) return;
  signalIfRunning(pid, "SIGKILL");
  process.stdout.write(`Force-stopped previous local development service (PID ${pid})\n`);
}

function processExists(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}
