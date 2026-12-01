import { resolveRepositoryPath } from "@platform/environment/repository.ts";
import {
  readDatabaseConfig,
  readDatabaseDriverName,
  readDatabaseFile,
  readDatabaseNamesText,
  readDatabaseUrl,
  readNamedDatabasePoolMax,
  readNamedDatabaseValue,
  readOptionalString,
} from "@platform/environment/read.ts";
import type { Database } from "@platform/capability/contracts.ts";
import {
  assertDatabaseName,
  createNamedDatabases,
  type OpenedDatabases,
} from "./named.ts";

type SqliteModule = typeof import("./sqlite.ts");
type PostgresModule = typeof import("./postgres.ts");
type MysqlModule = typeof import("./mysql.ts");

type ServerModules = {
  mkdir(path: string, options: { recursive: boolean }): Promise<void>;
  dirname(path: string): string;
};

type UrlDriver = "postgres" | "mysql";

type NamedTarget =
  | Readonly<{ name: string; driver: "sqlite"; file: string }>
  | Readonly<{ name: string; driver: "postgres"; url: string; poolMax: number }>
  | Readonly<{ name: string; driver: "mysql"; url: string; poolMax: number }>;

export async function openServerDatabase(
  environment: Readonly<Record<string, unknown>>,
): Promise<OpenedDatabases> {
  const { driver, poolMax } = readDatabaseConfig(environment);
  const modules = await loadServerModules();
  const database =
    driver === "sqlite"
      ? { driver: "sqlite" as const, file: readSqliteFile(environment) }
      : driver === "postgres"
        ? {
            driver: "postgres" as const,
            url: readServerUrl(driver, readDatabaseUrl(environment), "DATABASE_URL"),
            poolMax,
          }
        : {
            driver: "mysql" as const,
            url: readServerUrl(driver, readDatabaseUrl(environment), "DATABASE_URL"),
            poolMax,
          };
  const extras = readAdditionalDatabases(environment, {
    files: database.driver === "sqlite" ? [database.file] : [],
    targets:
      database.driver === "sqlite"
        ? configuredConnectionTargets(readDatabaseUrl(environment))
        : [connectionTarget(database.driver, database.url)],
  });
  const drivers = await loadDrivers(database.driver, extras);
  await mkdirSqliteTargets(
    modules,
    database.driver === "sqlite" ? [{ name: "default", ...database }, ...extras] : extras,
  );
  return {
    database: openDefaultDatabase(database, drivers),
    databases: createNamedDatabases(
      extras.map((item) => item.name),
      (name) => openNamedTarget(extras, name, drivers),
    ),
  };
}

async function loadDrivers(driver: "sqlite" | UrlDriver, extras: readonly NamedTarget[]) {
  const needsSqlite = driver === "sqlite" || extras.some((item) => item.driver === "sqlite");
  const needsPostgres = driver === "postgres" || extras.some((item) => item.driver === "postgres");
  const needsMysql = driver === "mysql" || extras.some((item) => item.driver === "mysql");
  const sqlite = needsSqlite ? await import("./sqlite.ts") : undefined;
  const postgres = needsPostgres ? await import("./postgres.ts") : undefined;
  const mysql = needsMysql ? await import("./mysql.ts") : undefined;
  return {
    sqlite,
    postgres,
    mysql,
    Sqlite: sqlite ? await sqlite.loadSqliteConstructor() : undefined,
    Pool: postgres ? await postgres.loadPgPool() : undefined,
    Mysql: mysql ? await mysql.loadMysqlPool() : undefined,
  };
}

function openDefaultDatabase(
  database:
    | Readonly<{ driver: "sqlite"; file: string }>
    | Readonly<{ driver: "postgres"; url: string; poolMax: number }>
    | Readonly<{ driver: "mysql"; url: string; poolMax: number }>,
  drivers: DriverModules,
): Database {
  if (database.driver === "postgres") {
    if (!drivers.postgres || !drivers.Pool) throw new Error("Database requires Postgres");
    return drivers.postgres.createPostgresDatabase(database.url, drivers.Pool, {
      max: database.poolMax,
    });
  }
  if (database.driver === "mysql") {
    if (!drivers.mysql || !drivers.Mysql) throw new Error("Database requires MySQL");
    return drivers.mysql.createMysqlDatabase(database.url, drivers.Mysql, {
      max: database.poolMax,
    });
  }
  if (!drivers.sqlite || !drivers.Sqlite) throw new Error("Database requires SQLite");
  return drivers.sqlite.createSqliteDatabase(database.file, drivers.Sqlite);
}

type DriverModules = Readonly<{
  sqlite?: SqliteModule;
  postgres?: PostgresModule;
  mysql?: MysqlModule;
  Sqlite?: Awaited<ReturnType<SqliteModule["loadSqliteConstructor"]>>;
  Pool?: Awaited<ReturnType<PostgresModule["loadPgPool"]>>;
  Mysql?: Awaited<ReturnType<MysqlModule["loadMysqlPool"]>>;
}>;

function openNamedTarget(
  extras: readonly NamedTarget[],
  name: string,
  drivers: DriverModules,
): Database {
  const item = extras.find((entry) => entry.name === name);
  if (!item) throw new Error(`Database is not configured: ${name}`);
  if (item.driver === "postgres") {
    if (!drivers.postgres || !drivers.Pool) throw new Error(`Database ${name} requires Postgres`);
    return drivers.postgres.createPostgresDatabase(item.url, drivers.Pool, {
      max: item.poolMax,
    });
  }
  if (item.driver === "mysql") {
    if (!drivers.mysql || !drivers.Mysql) throw new Error(`Database ${name} requires MySQL`);
    return drivers.mysql.createMysqlDatabase(item.url, drivers.Mysql, {
      max: item.poolMax,
    });
  }
  if (!drivers.sqlite || !drivers.Sqlite) throw new Error(`Database ${name} requires SQLite`);
  return drivers.sqlite.createSqliteDatabase(item.file, drivers.Sqlite);
}

async function mkdirSqliteTargets(modules: ServerModules, targets: readonly NamedTarget[]) {
  for (const target of targets) {
    if (target.driver !== "sqlite") continue;
    await modules.mkdir(modules.dirname(target.file), { recursive: true });
  }
}

function readServerUrl(driver: UrlDriver, value: unknown, label: string) {
  const url = readOptionalString(value, label);
  if (!url) throw new Error(`DATABASE_URL is required when DATABASE_DRIVER=${driver}`);
  return parseConnectionUrl(driver, url, label);
}

function readSqliteFile(environment: Readonly<Record<string, unknown>>) {
  return resolveRepositoryPath(
    readDatabaseFile(environment) ?? "packages/platform/runtime/sqlite/default.sqlite",
  );
}

function readAdditionalDatabases(
  environment: Readonly<Record<string, unknown>>,
  occupied: Readonly<{ files: readonly string[]; targets: readonly string[] }>,
) {
  const names = readDatabaseNames(readDatabaseNamesText(environment));
  const reserved = new Set<string>([
    ...occupied.files.map((file) => sqliteTarget(resolveRepositoryPath(file))),
    ...occupied.targets,
  ]);
  const used = new Set(reserved);
  const databases: NamedTarget[] = [];
  for (const name of names) {
    const driverKey = databaseVariable(name, "DRIVER");
    const configuredDriver = readNamedDatabaseValue(environment, name, "DRIVER");
    if (!configuredDriver) throw new Error(`${driverKey} is required`);
    const driver = readDatabaseDriverName(
      configuredDriver,
      `Unsupported Database driver for ${name}: ${configuredDriver}`,
    );
    if (driver === "sqlite") {
      const fileKey = databaseVariable(name, "FILE");
      const file = readNamedDatabaseValue(environment, name, "FILE");
      if (!file) throw new Error(`${fileKey} is required when ${driverKey}=sqlite`);
      const resolved = resolveRepositoryPath(file);
      claimDatabaseTarget(name, sqliteTarget(resolved), reserved, used);
      databases.push({ name, driver, file: resolved });
      continue;
    }
    const urlKey = databaseVariable(name, "URL");
    const url = readNamedDatabaseValue(environment, name, "URL");
    if (!url) throw new Error(`${urlKey} is required when ${driverKey}=${driver}`);
    const parsedUrl = parseConnectionUrl(driver, url, urlKey);
    const namedPoolMax = readNamedDatabasePoolMax(environment, name);
    claimDatabaseTarget(name, connectionTarget(driver, parsedUrl), reserved, used);
    databases.push({ name, driver, url: parsedUrl, poolMax: namedPoolMax });
  }
  return databases;
}

export { readNamedDatabasePoolMax };

function readDatabaseNames(value: unknown) {
  const text = readOptionalString(value, "DATABASE_NAMES");
  if (!text) return [];
  const names: string[] = [];
  for (const part of text.split(",")) {
    const name = part.trim();
    if (!name) throw new Error("DATABASE_NAMES contains an empty name");
    assertDatabaseName(name);
    if (names.includes(name)) throw new Error(`Duplicate database name: ${name}`);
    names.push(name);
  }
  return names;
}

function databaseVariable(name: string, suffix: "DRIVER" | "FILE" | "URL") {
  return `DATABASE_${name.toUpperCase()}_${suffix}`;
}

function sqliteTarget(file: string) {
  const platform = (globalThis as { process?: { platform?: string } }).process?.platform;
  const key = platform === "darwin" || platform === "win32" ? file.toLowerCase() : file;
  return `sqlite:${key}`;
}

function claimDatabaseTarget(
  name: string,
  target: string,
  reserved: ReadonlySet<string>,
  used: Set<string>,
) {
  if (reserved.has(target)) throw new Error(`Database ${name} uses the default database`);
  if (used.has(target)) throw new Error(`Database ${name} repeats another database target`);
  used.add(target);
}

function configuredConnectionTargets(configured: unknown) {
  const text = readOptionalString(configured, "DATABASE_URL");
  if (!text) return [];
  const driver = optionalUrlDriver(text);
  return driver ? [connectionTarget(driver, text)] : [];
}

function optionalUrlDriver(url: string): UrlDriver | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") return "postgres";
    if (parsed.protocol === "mysql:") return "mysql";
    return undefined;
  } catch {
    return undefined;
  }
}

function connectionTarget(driver: UrlDriver, url: string) {
  return `${driver}:${connectionIdentity(url, driver)}`;
}

function connectionIdentity(url: string, driver: UrlDriver) {
  const parsed = new URL(url);
  const protocol = parsed.protocol === "postgresql:" ? "postgres:" : parsed.protocol;
  const defaultPort = driver === "mysql" ? "3306" : "5432";
  const port = parsed.port === defaultPort ? "" : parsed.port;
  const host = port ? `${parsed.hostname.toLowerCase()}:${port}` : parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  const query = [...parsed.searchParams.entries()]
    .sort(([leftKey, leftValue], [rightKey, rightValue]) =>
      leftKey === rightKey ? leftValue.localeCompare(rightValue) : leftKey.localeCompare(rightKey),
    )
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
  return `${protocol}//${decodeUserinfo(parsed.username)}:${decodeUserinfo(parsed.password)}@${host}${pathname}${query ? `?${query}` : ""}`;
}

function decodeUserinfo(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseConnectionUrl(driver: UrlDriver, url: string, label: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${label} must be a ${driver} connection URL`);
  }
  if (driver === "postgres" && parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`${label} must use the postgres or postgresql protocol`);
  }
  if (driver === "mysql" && parsed.protocol !== "mysql:") {
    throw new Error(`${label} must use the mysql protocol`);
  }
  return url;
}

async function loadServerModules(): Promise<ServerModules> {
  const [fs, path] = await Promise.all([
    importSpecifier<{ mkdir(path: string, options: { recursive: boolean }): Promise<void> }>(
      "node:fs/promises",
    ),
    importSpecifier<{ dirname(path: string): string }>("node:path"),
  ]);
  return { ...fs, ...path };
}

function importSpecifier<T>(specifier: string): Promise<T> {
  return import(/* @vite-ignore */ specifier) as Promise<T>;
}
