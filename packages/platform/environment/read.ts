import { MIN_OPS_KEY_LENGTH } from "./ops-key.ts";
import { MIN_THEME_KEY_LENGTH } from "./theme-key.ts";

export { inactiveThemeScanGlobs, mapThemeSpecifier, readThemeDirectoryName, resolveThemeDirectory } from "./theme-directory.mjs";

const defaultAppName = "sitenera";
const appNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export type ServiceRole = "all" | "web" | "worker";
export type ServiceModeName = "development" | "production" | "test";
export type ProcessDeployment = "standalone" | "container" | "workers";
export type DatabaseDriverName = "sqlite" | "postgres" | "mysql";
export type S3Config = Readonly<{
  endpoint: string;
  publicEndpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}>;

export type LocalS3ProcessConfig = Readonly<{
  dataDir: string;
  origin: string;
  bucket: string;
  logRequests: boolean;
  corsOrigins: readonly string[];
}>;

export type DatabaseConfig = Readonly<{
  driver: DatabaseDriverName;
  poolMax: number;
}>;

export function readOptionalString(value: unknown, name?: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`${name ?? "environment value"} must be a string`);
  const text = value.trim();
  return text.length > 0 ? text : undefined;
}

export function readRequiredString(
  value: unknown,
  fallback: string | undefined,
  name: string,
): string {
  const result = readOptionalString(value, name) ?? fallback;
  if (!result) throw new Error(`${name} is required`);
  return result;
}

export function readHttpOrigin(
  value: unknown,
  fallback: string | undefined,
  name: string,
): string {
  const origin = readOptionalString(value, name) ?? fallback;
  if (!origin) throw new Error(`${name} is required`);
  const url = new URL(origin);
  if (!["http:", "https:"].includes(url.protocol) || url.origin !== origin) {
    throw new Error(`${name} must be an HTTP or HTTPS origin`);
  }
  return origin;
}

export function readOptionalFlag(value: unknown, label: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "boolean") return value;
  const text = (typeof value === "string" ? value : String(value)).trim().toLowerCase();
  if (!text) return undefined;
  if (text === "true" || text === "1") return true;
  if (text === "false" || text === "0") return false;
  throw new Error(`${label} must be true, false, 1, or 0`);
}

export function readFlag(value: unknown, label: string, fallback = false): boolean {
  return readOptionalFlag(value, label) ?? fallback;
}

export function readOptionalEnvironmentFlag(
  environment: Readonly<Record<string, unknown>>,
  key: "SERVICE_REMOTE_PROXY" | "QUEUE_CONSUMER_ENABLED",
): boolean | undefined {
  return readOptionalFlag(environment[key], key);
}

export function readBoundedInt(
  value: unknown,
  label: string,
  bounds: Readonly<{ min: number; max: number; fallback: number }>,
): number {
  return parseBoundedInt(value, label, bounds) ?? bounds.fallback;
}

function parseBoundedInt(
  value: unknown,
  label: string,
  bounds: Readonly<{ min: number; max: number; fallback?: number }>,
): number | undefined {
  if (value == null || (typeof value === "string" && value.trim() === "")) return bounds.fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < bounds.min || parsed > bounds.max) {
    throw new Error(`${label} must be between ${bounds.min} and ${bounds.max}`);
  }
  return parsed;
}

export function readRedisUrl(value: unknown, label = "CACHE_REDIS_URL"): string | undefined {
  const text = readOptionalString(value, label);
  if (!text) return undefined;
  return assertRedisUrl(text, label);
}

export function requireRedisUrl(value: unknown, label = "CACHE_REDIS_URL"): string {
  const url = readRedisUrl(value, label);
  if (!url) throw new Error(`${label} is not configured`);
  return url;
}

export function assertRedisUrl(value: string, label = "CACHE_REDIS_URL"): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be a redis:// or rediss:// URL`);
  }
  if ((url.protocol !== "redis:" && url.protocol !== "rediss:") || !url.hostname || url.hash || url.search) {
    throw new Error(`${label} must be a redis:// or rediss:// URL`);
  }
  return url.toString();
}

export function readPrefixedEntries(
  environment: Readonly<Record<string, unknown>>,
  prefix: string,
): readonly (readonly [string, unknown])[] {
  return Object.entries(environment).filter(([name]) => name.startsWith(prefix));
}

export function readAppName(environment: Readonly<Record<string, unknown>>): string {
  const value = environment.APP_NAME;
  if (value === undefined || value === null || value === "") return defaultAppName;
  if (typeof value !== "string") throw new Error("APP_NAME must be a string");
  const name = value.trim();
  if (!name) return defaultAppName;
  if (!appNamePattern.test(name)) {
    throw new Error(
      'APP_NAME must be 1-64 characters of letters, digits, ".", "_", or "-"',
    );
  }
  return name;
}

export function readServiceMode(environment: Readonly<Record<string, unknown>>): ServiceModeName {
  const value = environment.NODE_ENV;
  if (value === undefined || value === null || value === "") return "development";
  if (typeof value !== "string") throw new Error("NODE_ENV must be a string");
  const mode = value.trim();
  if (!mode) return "development";
  if (mode === "development" || mode === "production" || mode === "test") return mode;
  throw new Error("NODE_ENV must be development, production, or test");
}

export function readProcessDeployment(
  environment: Readonly<Record<string, unknown>>,
): Exclude<ProcessDeployment, "workers">;
export function readProcessDeployment(
  environment: Readonly<Record<string, unknown>>,
  options: Readonly<{ allowWorkers?: boolean }>,
): ProcessDeployment;
export function readProcessDeployment(
  environment: Readonly<Record<string, unknown>>,
  options?: Readonly<{ allowWorkers?: boolean }>,
): ProcessDeployment {
  const raw = environment.SERVICE_DEPLOYMENT;
  if (raw !== undefined && raw !== null && raw !== "" && typeof raw !== "string") {
    throw new Error("SERVICE_DEPLOYMENT must be a string");
  }
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || value === "standalone") return "standalone";
  if (value === "container") return "container";
  if (value === "workers" && options?.allowWorkers) return "workers";
  throw new Error("SERVICE_DEPLOYMENT must be standalone or container");
}

export function readServiceRole(value: unknown): ServiceRole {
  if (value === undefined || value === null || value === "") return "all";
  if (typeof value !== "string") throw new Error("SERVICE_ROLE must be a string");
  const text = value.trim();
  if (!text) return "all";
  if (text === "all" || text === "web" || text === "worker") return text;
  throw new Error("SERVICE_ROLE must be all, web, or worker");
}

export function readHostServiceRole(environment: Readonly<Record<string, unknown>>): ServiceRole {
  return readServiceRole(environment.SERVICE_ROLE);
}

export function readQueueConsumerDisabled(environment: Readonly<Record<string, unknown>>): boolean {
  return readOptionalFlag(environment.QUEUE_CONSUMER_ENABLED, "QUEUE_CONSUMER_ENABLED") === false;
}

export function readStandaloneQueueRequiresRedis(
  environment: Readonly<Record<string, unknown>>,
): boolean {
  return readHostServiceRole(environment) === "web" || readQueueConsumerDisabled(environment);
}

export function readCommaSeparated(value: unknown, label = "environment value"): readonly string[] {
  const text = readOptionalString(value, label);
  if (!text) return [];
  return text
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function parseAllowedOrigins(value: unknown): readonly string[] {
  return Object.freeze([
    ...new Set(readCommaSeparated(value, "SERVICE_ORIGINS").map((origin) => parseOrigin(origin))),
  ]);
}

function parseOrigin(value: string) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.origin !== value) {
    throw new Error(`SERVICE_ORIGINS must contain absolute HTTP or HTTPS origins: ${value}`);
  }
  return url.origin;
}

export function readServiceOrigins(environment: Readonly<Record<string, unknown>>): readonly string[] {
  return parseAllowedOrigins(environment.SERVICE_ORIGINS);
}

export function firstServiceOrigin(value: unknown, fallback = "http://localhost:3000"): string {
  return readCommaSeparated(value, "SERVICE_ORIGINS")[0] ?? fallback;
}

export function readOptionalListenPort(
  environment: Readonly<Record<string, unknown>>,
  key: "PORT" | "WORKER_HEALTH_PORT",
): number | undefined {
  return parseBoundedInt(environment[key], key, { min: 1, max: 65535 });
}

export function readTrimmedString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new Error(`${name} must be a string`);
  const text = value.trim();
  return text.length > 0 ? text : undefined;
}

export function readAppKey(environment: Readonly<Record<string, unknown>>): string | undefined {
  return readTrimmedString(environment.APP_KEY, "APP_KEY");
}

export function readOptionalOpsKey(value: unknown): string | undefined {
  const secret = readTrimmedString(value, "OPS_KEY");
  if (!secret || secret.length < MIN_OPS_KEY_LENGTH) return undefined;
  return secret;
}

export function readOpsKey(environment: Readonly<Record<string, unknown>>): string | undefined {
  return readOptionalOpsKey(environment.OPS_KEY);
}

export function readThemeKey(environment: Readonly<Record<string, unknown>>): string | undefined {
  const secret = readTrimmedString(environment.THEME_KEY, "THEME_KEY");
  if (!secret || secret.length < MIN_THEME_KEY_LENGTH) return undefined;
  return secret;
}

export function readBackgroundHeartbeatSeconds(value: unknown): number {
  return readBoundedInt(value, "BACKGROUND_HEARTBEAT_SECONDS", { min: 1, max: 3_600, fallback: 60 });
}

export function readHostBackgroundHeartbeatSeconds(
  environment: Readonly<Record<string, unknown>>,
): number {
  return readBackgroundHeartbeatSeconds(environment.BACKGROUND_HEARTBEAT_SECONDS);
}

export function readDatabaseDriverName(driver: string, message: string): DatabaseDriverName {
  if (driver === "sqlite" || driver === "postgres" || driver === "mysql") return driver;
  throw new Error(message);
}

export function readDatabaseDriver(value: unknown): DatabaseDriverName {
  const driver = readOptionalString(value, "DATABASE_DRIVER") ?? "sqlite";
  return readDatabaseDriverName(driver, `Unsupported Database driver: ${driver}`);
}

export function readDatabasePoolMax(value: unknown, label = "DATABASE_POOL_MAX"): number {
  return readBoundedInt(value, label, { min: 1, max: 200, fallback: 20 });
}

export function readDatabaseConfig(environment: Readonly<Record<string, unknown>>): DatabaseConfig {
  return {
    driver: readDatabaseDriver(environment.DATABASE_DRIVER),
    poolMax: readDatabasePoolMax(environment.DATABASE_POOL_MAX, "DATABASE_POOL_MAX"),
  };
}

export function readDatabaseFile(environment: Readonly<Record<string, unknown>>): string | undefined {
  return readOptionalString(environment.DATABASE_FILE, "DATABASE_FILE");
}

export function readDatabaseUrl(environment: Readonly<Record<string, unknown>>): string | undefined {
  return readOptionalString(environment.DATABASE_URL, "DATABASE_URL");
}

export function readDatabaseNamesText(environment: Readonly<Record<string, unknown>>): string | undefined {
  return readOptionalString(environment.DATABASE_NAMES, "DATABASE_NAMES");
}

export function readNamedDatabaseValue(
  environment: Readonly<Record<string, unknown>>,
  name: string,
  suffix: "DRIVER" | "FILE" | "URL" | "POOL_MAX",
): string | undefined {
  const key = `DATABASE_${name.toUpperCase()}_${suffix}`;
  return readOptionalString(environment[key], key);
}

export function readNamedDatabasePoolMax(
  environment: Readonly<Record<string, unknown>>,
  name: string,
): number {
  const poolMaxKey = `DATABASE_${name.toUpperCase()}_POOL_MAX`;
  const named = readNamedDatabaseValue(environment, name, "POOL_MAX");
  if (named) return readDatabasePoolMax(named, poolMaxKey);
  return readDatabasePoolMax(environment.DATABASE_POOL_MAX, "DATABASE_POOL_MAX");
}

export function readMemoryQueueConcurrency(value: unknown): number {
  return readBoundedInt(value, "QUEUE_CONCURRENCY", { min: 1, max: 250, fallback: 16 });
}

export function readHostMemoryQueueConcurrency(environment: Readonly<Record<string, unknown>>): number {
  return readMemoryQueueConcurrency(environment.QUEUE_CONCURRENCY);
}

export function readRedisQueueConcurrency(environment: Readonly<Record<string, unknown>>): number {
  const override = environment.QUEUE_REDIS_CONCURRENCY;
  const hasOverride = typeof override === "string" ? override.trim() !== "" : override != null;
  return readNullableBoundedInt(
    hasOverride ? override : environment.QUEUE_CONCURRENCY,
    hasOverride ? "QUEUE_REDIS_CONCURRENCY" : "QUEUE_CONCURRENCY",
    32,
  );
}

export function readWorkersQueueConcurrency(value: unknown): number | undefined {
  return parseBoundedInt(value, "QUEUE_WORKERS_CONCURRENCY", { min: 1, max: 100 });
}

export function readCacheRedisUrl(environment: Readonly<Record<string, unknown>>): string | undefined {
  return readRedisUrl(environment.CACHE_REDIS_URL, "CACHE_REDIS_URL");
}

export function requireCacheRedisUrl(environment: Readonly<Record<string, unknown>>): string {
  return requireRedisUrl(environment.CACHE_REDIS_URL, "CACHE_REDIS_URL");
}

export function readPublicationCacheRedisUrl(environment: Readonly<Record<string, unknown>>): string | undefined {
  const publication = readRedisUrl(environment.CACHE_PUBLICATION_REDIS_URL, "CACHE_PUBLICATION_REDIS_URL");
  if (!publication) return undefined;
  const primary = new URL(requireCacheRedisUrl(environment));
  const target = new URL(publication);
  if (primary.hostname.toLowerCase() === target.hostname.toLowerCase() &&
      (primary.port || "6379") === (target.port || "6379") &&
      Number(primary.pathname.slice(1)) === Number(target.pathname.slice(1))) {
    throw new Error("CACHE_PUBLICATION_REDIS_URL must identify a different Redis database");
  }
  return publication;
}

export function readCoordinationRedisUrl(
  environment: Readonly<Record<string, unknown>>,
): string | undefined {
  return readRedisUrl(environment.COORDINATION_REDIS_URL, "COORDINATION_REDIS_URL");
}

export function requireCoordinationRedisUrl(environment: Readonly<Record<string, unknown>>): string {
  return requireRedisUrl(environment.COORDINATION_REDIS_URL, "COORDINATION_REDIS_URL");
}

export function readQueueRedisUrl(environment: Readonly<Record<string, unknown>>): string | undefined {
  return readRedisUrl(environment.QUEUE_REDIS_URL, "QUEUE_REDIS_URL");
}

export function requireQueueRedisUrl(environment: Readonly<Record<string, unknown>>): string {
  return requireRedisUrl(environment.QUEUE_REDIS_URL, "QUEUE_REDIS_URL");
}

export function readCacheDir(environment: Readonly<Record<string, unknown>>): string | undefined {
  return readOptionalString(environment.CACHE_DIR, "CACHE_DIR");
}

export function readGeoDbPath(
  environment: Readonly<Record<string, unknown>>,
  kind: "country" | "city" | "asn",
): string | undefined {
  const key = kind === "country"
    ? "GEOIP_COUNTRY_DB_PATH"
    : kind === "city"
      ? "GEOIP_CITY_DB_PATH"
      : "GEOIP_ASN_DB_PATH";
  return readOptionalString(environment[key], key);
}

export function readS3Config(
  environment: Readonly<Record<string, unknown>>,
  deployment: "standalone" | "container",
): S3Config {
  const standalone = deployment === "standalone";
  const endpoint = readHttpOrigin(
    environment.S3_ENDPOINT,
    standalone ? "http://localhost:3002" : undefined,
    "S3_ENDPOINT",
  );
  return {
    endpoint,
    publicEndpoint: readHttpOrigin(environment.S3_PUBLIC_ENDPOINT, endpoint, "S3_PUBLIC_ENDPOINT"),
    region: readRequiredString(environment.S3_REGION, "us-east-1", "S3_REGION"),
    bucket: readRequiredString(environment.S3_BUCKET, standalone ? "default" : undefined, "S3_BUCKET"),
    accessKeyId: readRequiredString(
      environment.S3_ACCESS_KEY_ID,
      standalone ? "S3RVER" : undefined,
      "S3_ACCESS_KEY_ID",
    ),
    secretAccessKey: readRequiredString(
      environment.S3_SECRET_ACCESS_KEY,
      standalone ? "S3RVER" : undefined,
      "S3_SECRET_ACCESS_KEY",
    ),
    forcePathStyle: readFlag(environment.S3_FORCE_PATH_STYLE, "S3_FORCE_PATH_STYLE", true),
  };
}

export function readNodeStorageDriver(environment: Readonly<Record<string, unknown>>) {
  const driver = readOptionalString(environment.STORAGE_DRIVER, "STORAGE_DRIVER") ?? "s3";
  if (driver !== "s3" && driver !== "filesystem") throw new Error("STORAGE_DRIVER must be s3 or filesystem");
  return driver;
}

export function readPublicStorageBase(
  environment: Readonly<Record<string, unknown>>,
  deployment: ProcessDeployment,
): string | undefined {
  const fromTarget = readOptionalEnvironmentFlag(environment, "SERVICE_REMOTE_PROXY");
  if (!fromTarget && deployment !== "workers" && readNodeStorageDriver(environment) === "filesystem") return undefined;
  const key = fromTarget ? "OPS_PUBLIC_STORAGE_BASE" : "STORAGE_ORIGIN";
  const origin = readOptionalString(environment[key], key);
  if (!origin) return undefined;
  const url = new URL(origin);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.includes("?") || url.href.includes("#")) {
    throw new Error(`${key} must be an absolute HTTP or HTTPS base URL without credentials, query, or fragment`);
  }
  const base = url.href.replace(/\/+$/, "");
  if (fromTarget || deployment === "workers") return base;
  const pathStyle = readFlag(environment.S3_FORCE_PATH_STYLE, "S3_FORCE_PATH_STYLE", true);
  if (!pathStyle) return base;
  const bucket = readOptionalString(environment.S3_BUCKET, "S3_BUCKET") ?? (deployment === "standalone" ? "default" : undefined);
  if (!bucket || bucket.includes("/")) throw new Error("S3_BUCKET must be a single path segment");
  return `${base}/${encodeURIComponent(bucket)}`;
}

export function readR2Upload(environment: Readonly<Record<string, unknown>>): S3Config | undefined {
  const configured = ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"]
    .some((key) => readOptionalString(environment[key], key));
  return configured ? readS3Config({ ...environment, S3_REGION: readOptionalString(environment.S3_REGION, "S3_REGION") ?? "auto" }, "container") : undefined;
}

export function readLocalS3Process(
  environment: Readonly<Record<string, unknown>>,
): LocalS3ProcessConfig {
  const configured = readCommaSeparated(environment.SERVICE_ORIGINS, "SERVICE_ORIGINS");
  return {
    dataDir: readOptionalString(environment.S3_DATA_DIR, "S3_DATA_DIR") ?? "packages/platform/runtime/s3",
    origin: readOptionalString(environment.STORAGE_ORIGIN, "STORAGE_ORIGIN") ?? "http://localhost:3002",
    bucket: readOptionalString(environment.S3_BUCKET, "S3_BUCKET") ?? "default",
    logRequests: readFlag(environment.S3_LOG_REQUESTS, "S3_LOG_REQUESTS"),
    corsOrigins: configured.length > 0 ? configured : ["http://localhost:3000"],
  };
}

function readNullableBoundedInt(value: unknown, label: string, fallback: number): number {
  return readBoundedInt(value, label, { min: 1, max: 250, fallback });
}
