import type { JsonValue } from "@platform/schema/index.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../../common/config/contracts.ts";
import { cmsModuleReferencePattern } from "../value/index.ts";
import { CmsConflictError } from "../shared.ts";
import { CmsSiteValidationError } from "../site/errors.ts";
import {
  cmsConfigFrom,
  cmsSiteConsentConfigKey,
  cmsSiteOwnerId,
  commitConfigPlans,
  readConsentRecord,
  readSiteRecord,
} from "../site/document.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";

type NormalizedConsent = Readonly<{
  consentPolicy: Readonly<{ reference: string; id: string }>;
  cookiePolicy?: Readonly<{ reference: string; id: string }>;
  version: number;
  maxAgeDays: number;
}>;

export type CmsConsentRecord = Readonly<{
  siteId: string;
  revision: number | null;
  consent: unknown;
}>;

export function createCmsConsentService(database: Database, config: Config = cmsConfigFrom(database)) {
  return {
    async read(_siteId?: string): Promise<CmsConsentRecord | undefined> {
      const site = await readSiteRecord(config);
      if (!site) return undefined;
      const consent = await readConsentRecord(config);
      return { siteId: cmsSiteOwnerId, revision: consent?.version ?? null, consent: consent?.value ?? null };
    },
    async update(
      _siteId: string | undefined,
      input: Readonly<{ expectedRevision?: number; consent: unknown }>,
    ): Promise<CmsConsentRecord> {
      await requireOperationalSite(database, undefined, config);
      const current = await readConsentRecord(config);
      const expected = input.expectedRevision;
      if (current) {
        if (expected !== current.version) throw new CmsConflictError("CMS consent revision conflict");
      } else if (expected !== undefined) {
        throw new CmsConflictError("CMS consent revision conflict");
      }
      if (input.consent === null) {
        await commitConsent(database, config, null, current?.version);
        const saved = await readConsentRecord(config);
        return { siteId: cmsSiteOwnerId, revision: saved?.version ?? null, consent: null };
      }
      const normalized = normalizeConsent(input.consent);
      if (!normalized) throw new CmsSiteValidationError("Invalid consent");
      const next = manageConsentVersion(normalized, current?.value);
      if (!next) throw new CmsSiteValidationError("Invalid consent");
      await commitConsent(database, config, next as JsonValue, current?.version);
      const saved = await readConsentRecord(config);
      return { siteId: cmsSiteOwnerId, revision: saved?.version ?? null, consent: saved?.value ?? null };
    },
  };
}

async function commitConsent(database: Database, config: Config, value: JsonValue, version: number | undefined) {
  const plan = await config.prepareSet(cmsSiteConsentConfigKey, { value, visibility: "private" }, "admin", version);
  const plans = version === undefined
    ? [config.prepareLiveGuard(cmsSiteConsentConfigKey), plan]
    : [plan];
  try {
    await commitConfigPlans(database, plans);
  } catch (error) {
    if (version === undefined && error instanceof CmsConflictError) {
      throw new CmsConflictError("CMS consent revision conflict");
    }
    throw error;
  }
}

export function normalizeConsent(input: unknown): NormalizedConsent | undefined {
  if (input === undefined || input === null) return undefined;
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail("Invalid consent");
  const value = input as Record<string, unknown>;
  const consentPolicy = normalizeConsentPolicy(value.consentPolicy, "consentPolicy", true) ?? fail("Invalid consent.consentPolicy");
  const cookiePolicy = normalizeConsentPolicy(value.cookiePolicy, "cookiePolicy", false);
  const version = readPositiveInteger(value.version, "consent.version");
  const maxAgeDays = readPositiveInteger(value.maxAgeDays, "consent.maxAgeDays");
  return {
    consentPolicy,
    ...(cookiePolicy ? { cookiePolicy } : {}),
    version,
    maxAgeDays,
  };
}

export function manageConsentVersion(candidate: NormalizedConsent | undefined, currentInput: unknown) {
  if (!candidate) return undefined;
  const current = normalizeConsent(currentInput);
  if (!current) return { ...candidate, version: 1 };
  const candidateValue = Object.fromEntries(Object.entries(candidate).filter(([key]) => key !== "version"));
  const { version: currentVersion, ...currentValue } = current;
  if (JSON.stringify(candidateValue) === JSON.stringify(currentValue)) {
    const version = candidate.version === currentVersion + 1 ? candidate.version : currentVersion;
    return { ...candidate, version };
  }
  return { ...candidate, version: readPositiveInteger(currentVersion + 1, "consent.version") };
}

export { consentVisit, consentVisitMode, type ConsentPlace, type ConsentVisit, type ConsentVisitMode } from "./visit.ts";

export async function listConsentDocuments(database: Database, _siteIds: readonly string[] = []) {
  const documents = new Map<string, string>();
  const consent = await readConsentRecord(cmsConfigFrom(database));
  if (consent?.value && typeof consent.value === "object") documents.set(cmsSiteOwnerId, JSON.stringify(consent.value));
  return documents;
}

function normalizeConsentPolicy(input: unknown, field: string, required: boolean) {
  if ((input === undefined || input === null) && !required) return undefined;
  if (!input || typeof input !== "object" || Array.isArray(input)) return fail(`Invalid consent.${field}`);
  const value = input as Record<string, unknown>;
  const reference = readString(value.reference, `consent.${field}.reference`, 128);
  if (!cmsModuleReferencePattern.test(reference)) return fail(`Invalid consent.${field}.reference`);
  return { reference, id: readString(value.id, `consent.${field}.id`, 128) };
}

function readString(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") fail(`Invalid ${field}`);
  const result = value.trim();
  if (!result || result.length > max) fail(`Invalid ${field}`);
  return result;
}

function readPositiveInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) fail(`Invalid ${field}`);
  return value as number;
}

function fail(message: string): never {
  throw new CmsSiteValidationError(message);
}
