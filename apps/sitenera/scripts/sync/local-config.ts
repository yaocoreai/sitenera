import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, basename, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { copyConfiguredDatabase } from "./copy.ts";
import type { SyncMode } from "./plan.ts";

async function localConfig(root: string, file: string) {
  const values = parseEnv(await readFile(resolve(root,file), "utf8"));
  const driver = values.DATABASE_DRIVER;
  const env: Record<string,string> = {};
  if (driver === "sqlite" && values.DATABASE_FILE) {
    const path = resolve(root,values.DATABASE_FILE);
    const info = await stat(path).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT") throw err;
      return undefined;
    });
    env.DATABASE_DRIVER = driver;
    env.DATABASE_FILE = path;
    return { env, identity: info ? "file:"+info.dev+":"+info.ino : join(await realpath(dirname(path)),basename(path)) };
  }
  if ((driver !== "postgres" && driver !== "mysql") || !values.DATABASE_URL) throw new Error("Expected a local database configuration");
  const url = new URL(values.DATABASE_URL);
  if (!["localhost","127.0.0.1","[::1]"].includes(url.hostname) || url.search || !url.pathname.slice(1) ||
      !(driver === "postgres" ? ["postgres:","postgresql:"] : ["mysql:"]).includes(url.protocol)) throw new Error("Expected a loopback database URL");
  env.DATABASE_DRIVER = driver;
  env.DATABASE_URL = url.href;
  return { env, identity: driver+":"+(url.port || (driver==="mysql"?"3306":"5432"))+"/"+decodeURIComponent(url.pathname.slice(1)) };
}

export async function copyLocalFiles(root: string, source: string, target: string, tables?: string, structure?: SyncMode, data?: SyncMode) {
  const from = await localConfig(root, source);
  const to = await localConfig(root, target);
  if (from.identity === to.identity) throw new Error("Source and target refer to the same database");
  if (from.env.DATABASE_FILE) await stat(from.env.DATABASE_FILE);
  await copyConfiguredDatabase(root, "standalone", from.env, to.env, tables, structure, data);
}
