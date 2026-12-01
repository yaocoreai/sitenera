import { readTrimmedString } from "@platform/environment/read.ts";
import { MIN_OPS_KEY_LENGTH } from "@platform/environment/ops-key.ts";
import { MIN_THEME_KEY_LENGTH } from "@platform/environment/theme-key.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { AppDatabase, Database, NamedDatabases } from "@platform/capability/contracts.ts";
import type { Coordination } from "@platform/coordination/contracts.ts";
import type { Email } from "@platform/email/contracts.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import type { ServiceDeployment, ServiceMode } from "@platform/runtime/deployment.ts";
import type { DocumentConsentMode } from "@platform/service/context-port.ts";
import type { AI } from "../ai/contracts.ts";
import type { AuthService } from "../auth/service.ts";
import type { BotService } from "../bot/capability.ts";
import {
  attachCapabilities,
  type CapabilityDefinition,
  type CapabilityMethods,
  type CapabilityMethodsFrom,
} from "../capability/index.ts";
import type { Challenge } from "../challenge/contracts.ts";
import type { Config } from "../config/contracts.ts";
import type { CryptoService } from "../crypto/contracts.ts";
import type { Enums } from "../enum/contracts.ts";
import type { Event } from "../event/contracts.ts";
import type { GeoService } from "../geo/service.ts";
import type { Payment } from "../payment/contracts.ts";
import type { JobPublisher, Queue } from "../queue/model/contracts.ts";
import { registeredAppCapabilities } from "./registry.ts";
import type { Schedule } from "../schedule/contracts.ts";
import type { Storage } from "../storage/contracts.ts";
import type { Translation } from "../translation/contracts.ts";

export type { AppDatabase, Cache, Database, NamedDatabases };
export type { ServiceDeployment, ServiceMode };

export type ServicePlatform = Readonly<{
  deployment: ServiceDeployment;
  mode: ServiceMode;
  environment: Readonly<Record<string, unknown>>;
  appName: string;
}>;

export type ServiceConfiguration = Readonly<{
  allowedOrigins: readonly string[];
  adminSkipLogin?: boolean;
  ops?: boolean;
  trustProxy?: boolean;
  trustedClientIpHeaders?: readonly string[];
  publicStorageBase?: string;
  archiveHomepageSnapshots?: true;
  staticDocumentUrls?: readonly string[];
  staticDocumentOrigins?: readonly string[];
  publishStaticOriginInventory?: (version: number, origins: readonly string[], addresses: readonly string[]) => Promise<void>;
  publishPublicFilesToCache?: true;
  documentConsentMode?: DocumentConsentMode;
  homepageWarmRequests?: (url: URL) => Promise<readonly (typeof fetch)[] | undefined>;
  pageWarmRequests?: ServiceConfiguration["homepageWarmRequests"];
  publishWarmedDocument?: (url: URL, version: string, current: () => Promise<boolean>, signal: AbortSignal, preparedTranslation?: string, page?: number) => Promise<number | void>;
  retireObsoleteStaticDocument?: (url: URL, obsolete: () => Promise<boolean>) => Promise<void>;
  manageStaticDocument?: (url: URL, command: { operation: "status" } |
    { operation: "rollback" | "disable" | "restore"; expectedRevision: string | null }) => Promise<unknown>;
  publishTranslationRelease?: (database: Database, candidate: Readonly<{ locale: string; generation: string }>, addresses: readonly string[], signal: AbortSignal) => Promise<"published" | "pending" | "superseded">;
}>;

export type ServiceSecrets = Readonly<{
  appKey?: string;
  opsKey?: string;
  themeKey?: string;
  cryptoDomainKeys?: Readonly<Record<string, string>>;
}>;

export type DatabaseSource = Database | (() => Database | Promise<Database>);
export type NamedDatabasesSource = NamedDatabases | (() => NamedDatabases | Promise<NamedDatabases>);

export const databaseInjection: unique symbol = Symbol("databaseInjection");

export type DatabaseInjection = Readonly<{
  database?: DatabaseSource;
  databases?: NamedDatabasesSource;
}>;

export type BaseAppContext = Readonly<{
  platform: ServicePlatform;
  configuration: ServiceConfiguration;
  secrets: ServiceSecrets;
  [databaseInjection]?: DatabaseInjection;
}>;

export type AppCapabilityMethods = Readonly<{
  database(): Promise<AppDatabase>;
  cache(): Promise<Cache>;
  coordination(): Promise<Coordination>;
  geo(): Promise<GeoService>;
  bot(): Promise<BotService>;
  crypto(): Promise<CryptoService>;
  auth(): Promise<AuthService>;
  config(): Promise<Config>;
  email(): Promise<Email>;
  challenge(): Promise<Challenge>;
  enum(): Promise<Enums>;
  translation(): Promise<Translation>;
  queue(): Promise<Queue>;
  jobPublisher(): Promise<JobPublisher>;
  event(): Promise<Event>;
  schedule(): Promise<Schedule>;
  storage(): Promise<Storage>;
  telemetry(): Promise<TelemetryEngine>;
  ai(): Promise<AI>;
  payment(): Promise<Payment>;
}>;

export type AppContext<
  TCapabilities extends CapabilityMethods = AppCapabilityMethods,
> = Readonly<BaseAppContext & TCapabilities>;

export function createAppContext<
  const TDefinitions extends readonly CapabilityDefinition<string, unknown>[] = readonly [],
>(
  input: Readonly<{
    platform: Readonly<{
      deployment: ServiceDeployment;
      mode: ServiceMode;
      environment?: Readonly<Record<string, unknown>>;
      appName?: string;
    }>;
    configuration: ServiceConfiguration;
    secrets?: ServiceSecrets;
    database?: Database | (() => Database | Promise<Database>);
    databases?: NamedDatabases | (() => NamedDatabases | Promise<NamedDatabases>);
    capabilities?: TDefinitions;
  }>,
): AppContext<CapabilityMethodsFrom<TDefinitions>> {
  const trustedClientIpHeaders = input.configuration.trustedClientIpHeaders
    ? Object.freeze([...input.configuration.trustedClientIpHeaders])
    : undefined;
  const base: BaseAppContext = Object.freeze({
    platform: Object.freeze({
      deployment: input.platform.deployment,
      mode: input.platform.mode,
      environment: Object.freeze({ ...(input.platform.environment ?? {}) }),
      appName: resolveAppName(input.platform.appName),
    }),
    configuration: Object.freeze({
      allowedOrigins: Object.freeze([...input.configuration.allowedOrigins]),
      ...(input.configuration.adminSkipLogin === undefined
        ? {}
        : { adminSkipLogin: input.configuration.adminSkipLogin }),
      ...(input.configuration.ops === undefined ? {} : { ops: input.configuration.ops }),
      ...(input.configuration.trustProxy === undefined
        ? {}
        : { trustProxy: input.configuration.trustProxy }),
      ...(trustedClientIpHeaders ? { trustedClientIpHeaders } : {}),
      ...(input.configuration.publicStorageBase
        ? { publicStorageBase: input.configuration.publicStorageBase }
        : {}),
      ...(input.configuration.archiveHomepageSnapshots ? { archiveHomepageSnapshots: true as const } : {}),
      ...(input.configuration.staticDocumentUrls?.length ? { staticDocumentUrls: Object.freeze([...input.configuration.staticDocumentUrls]) } : {}),
      ...(input.configuration.staticDocumentOrigins?.length ? { staticDocumentOrigins: Object.freeze([...input.configuration.staticDocumentOrigins]) } : {}),
      ...(input.configuration.publishStaticOriginInventory ? { publishStaticOriginInventory: input.configuration.publishStaticOriginInventory } : {}),
      ...(input.configuration.publishPublicFilesToCache ? { publishPublicFilesToCache: true as const } : {}),
      ...(input.configuration.documentConsentMode ? { documentConsentMode: input.configuration.documentConsentMode } : {}),
      ...(input.configuration.homepageWarmRequests ? { homepageWarmRequests: input.configuration.homepageWarmRequests } : {}),
      ...(input.configuration.pageWarmRequests ? { pageWarmRequests: input.configuration.pageWarmRequests } : {}),
      ...(input.configuration.publishWarmedDocument ? { publishWarmedDocument: input.configuration.publishWarmedDocument } : {}),
      ...(input.configuration.retireObsoleteStaticDocument ? { retireObsoleteStaticDocument: input.configuration.retireObsoleteStaticDocument } : {}),
      ...(input.configuration.manageStaticDocument ? { manageStaticDocument: input.configuration.manageStaticDocument } : {}),
      ...(input.configuration.publishTranslationRelease ? { publishTranslationRelease: input.configuration.publishTranslationRelease } : {}),
    }),
    secrets: freezeSecrets(input.secrets),
    ...(input.database === undefined && input.databases === undefined
      ? {}
      : {
          [databaseInjection]: {
            ...(input.database === undefined ? {} : { database: input.database }),
            ...(input.databases === undefined ? {} : { databases: input.databases }),
          },
        }),
  });
  return attachCapabilities(
    base,
    withDatabaseCapability(input.capabilities ?? []) as unknown as TDefinitions,
  );
}

function resolveAppName(value: string | undefined) {
  if (value === undefined) return "sitenera";
  if (typeof value !== "string") throw new TypeError("Invalid app name");
  const name = value.trim();
  return name || "sitenera";
}

function freezeSecrets(secrets: ServiceSecrets | undefined): ServiceSecrets {
  const appKey = secrets?.appKey === undefined ? undefined : readTrimmedString(secrets.appKey, "APP_KEY");
  const opsKey = secrets?.opsKey === undefined ? undefined : readTrimmedString(secrets.opsKey, "OPS_KEY");
  if (opsKey && opsKey.length < MIN_OPS_KEY_LENGTH) {
    throw new Error(`OPS_KEY must contain at least ${MIN_OPS_KEY_LENGTH} characters`);
  }
  const themeKey = secrets?.themeKey === undefined ? undefined : readTrimmedString(secrets.themeKey, "THEME_KEY");
  if (themeKey && themeKey.length < MIN_THEME_KEY_LENGTH) {
    throw new Error(`THEME_KEY must contain at least ${MIN_THEME_KEY_LENGTH} characters`);
  }
  const cryptoDomainKeys = trimDomainSecrets(secrets?.cryptoDomainKeys);
  return Object.freeze({
    ...(appKey ? { appKey } : {}),
    ...(opsKey ? { opsKey } : {}),
    ...(themeKey ? { themeKey } : {}),
    ...(cryptoDomainKeys && Object.keys(cryptoDomainKeys).length > 0
      ? { cryptoDomainKeys }
      : {}),
  });
}

function trimDomainSecrets(
  keys: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> | undefined {
  if (!keys) return undefined;
  const copy: Record<string, string> = {};
  for (const [domain, secret] of Object.entries(keys)) {
    const text = secret.trim();
    if (text) copy[domain] = text;
  }
  return Object.keys(copy).length > 0 ? Object.freeze(copy) : undefined;
}

function withDatabaseCapability(
  definitions: readonly CapabilityDefinition<string, unknown>[],
) {
  if (definitions.some((item) => item.name === "database")) return definitions;
  const database = registeredAppCapabilities().find((item) => item.name === "database");
  if (!database) throw new Error("Database capability is not registered");
  return [database, ...definitions];
}
