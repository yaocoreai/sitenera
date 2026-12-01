import type { JsonValue } from "@platform/schema/index.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../../common/config/contracts.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError, status, text } from "../shared.ts";
import {
  cmsConfigFrom,
  cmsSiteManifestConfigKey,
  cmsSiteOwnerId,
  commitConfigPlans,
  readManifestRecord,
  type ManifestDocument,
} from "../site/document.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";

export function createCmsManifestService(database: Database, config: Config = cmsConfigFrom(database)) {
  return {
    async read() {
      const record = await readManifestRecord(config);
      return record ? map(record.value, record.version) : undefined;
    },
    async list(_siteId?: string, _filters?: Readonly<Record<string, unknown>>) {
      const record = await this.read();
      return record ? [record] : [];
    },
    async get() {
      return this.read();
    },
    async create(_siteId: string | undefined, input: Record<string, unknown>) {
      await requireOperationalSite(database, undefined, config);
      if (await readManifestRecord(config)) throw new CmsConflictError("CMS Manifest template scope already exists");
      return save(config, database, undefined, input, new Date().toISOString(), undefined);
    },
    async update(_id: string, input: Record<string, unknown>) {
      const current = await readManifestRecord(config);
      if (!current) throw new CmsNotFoundError("CMS Manifest template not found");
      await requireOperationalSite(database, undefined, config);
      const expected = revision(input.expectedRevision);
      if (expected !== current.version) throw new CmsConflictError("CMS Manifest template revision conflict");
      return save(config, database, current.value, input, current.value.createdAt, current.version);
    },
    async delete(_id: string, expectedInput: unknown) {
      const current = await readManifestRecord(config);
      if (!current) throw new CmsNotFoundError("CMS Manifest template not found");
      await requireOperationalSite(database, undefined, config);
      if (revision(expectedInput) !== current.version) throw new CmsConflictError("CMS Manifest template revision conflict");
      await commitConfigPlans(database, [await config.prepareDelete(cmsSiteManifestConfigKey, "admin", current.version)]);
      return { id: cmsSiteOwnerId, deleted: true as const };
    },
  };
}

async function save(config: Config, database: Database, current: ManifestDocument | undefined, input: Record<string, unknown>, createdAt: string, version: number | undefined) {
  const now = new Date().toISOString();
  const document: ManifestDocument = {
    remark: input.remark === undefined ? current?.remark ?? null : optionalText(input.remark),
    manifestJson: (input.manifestJson === undefined ? current?.manifestJson : manifestJson(input.manifestJson)) as JsonValue,
    status: status(input.status, current?.status),
    createdAt,
    updatedAt: now,
  };
  if (!document.manifestJson) throw new CmsValidationError("manifestJson must be a JSON object");
  const plan = await config.prepareSet(cmsSiteManifestConfigKey, { value: { ...document }, visibility: "private" }, "admin", version);
  const plans = version === undefined
    ? [config.prepareLiveGuard(cmsSiteManifestConfigKey), plan]
    : [plan];
  try {
    const saved = (await commitConfigPlans(database, plans)).at(-1);
    if (!saved) throw new CmsConflictError("CMS Manifest template scope already exists");
    return map(document, saved.version);
  } catch (error) {
    if (version === undefined && error instanceof CmsConflictError) {
      throw new CmsConflictError("CMS Manifest template scope already exists");
    }
    throw error;
  }
}

function manifestJson(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CmsValidationError("manifestJson must be a JSON object");
  if (JSON.stringify(value).length > 400_000) throw new CmsValidationError("manifestJson is too large");
  return value;
}

function optionalText(value: unknown) {
  return value === undefined || value === null || value === "" ? null : text(value, "remark", 500)!;
}

function revision(value: unknown) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1) throw new CmsValidationError("Invalid expectedRevision");
  return result;
}

function map(document: ManifestDocument, version: number) {
  return {
    id: cmsSiteOwnerId,
    siteId: cmsSiteOwnerId,
    domainId: null as string | null,
    remark: document.remark,
    manifestJson: document.manifestJson,
    status: document.status,
    revision: version,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}
