import { orm } from "@platform/database/builder.ts";
import { canonicalPolicyPublishes, type CmsCanonicalPolicy } from "@service/features/cms/contract/canonical-policy.ts";
import { requireIndexNowKey } from "./indexnow.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../../common/config/contracts.ts";
import { normalizeDomain, settleDomains } from "./rules.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError, integer, text } from "../shared.ts";
import {
  cmsConfigFrom,
  cmsSiteDomainsConfigKey,
  cmsSiteOwnerId,
  commitConfigPlans,
  readDomainsRecord,
  readSiteRecord,
  type DomainDocument,
} from "../site/document.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";

export function createCmsDomainService(database: Database, config: Config = cmsConfigFrom(database)) {
  return {
    async list(_siteId: string | undefined, input: Readonly<{ offset: number; limit: number; keyword?: string; canonicalPolicy?: CmsCanonicalPolicy }>) {
      await requireOperationalSite(database, undefined, config);
      const items = (await readDomainsRecord(config)).value.items.filter((domain) => {
        if (input.canonicalPolicy && domain.canonicalPolicy !== input.canonicalPolicy) return false;
        if (input.keyword && !domain.host.toLowerCase().includes(input.keyword.toLowerCase())) return false;
        return true;
      });
      return { items: items.slice(input.offset, input.offset + input.limit).map(map), total: items.length };
    },
    async get(idInput: string) {
      const id = text(idInput, "domainId", 36)!;
      const domain = (await readDomainsRecord(config)).value.items.find((item) => item.id === id);
      return domain ? map(domain) : undefined;
    },
    async create(_siteId: string | undefined, input: Record<string, unknown>) {
      const domains = await readDomainsRecord(config);
      const site = await requireOperationalSite(database, undefined, config);
      if (domains.value.items.length >= 100) throw new CmsValidationError("A site can have at most 100 domains");
      const value = normalizeDomain(input, site.value.supportedLocales);
      if (domains.value.items.some((domain) => domain.host === value.host)) throw new CmsValidationError("Duplicate domain host");
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const indexNowFileId = await optionalIndexNowFile(database, id, value.canonicalPolicy, input.indexNowFileId, null);
      const created: DomainDocument = {
        id,
        host: value.host,
        defaultLocale: value.defaultLocale,
        canonicalPolicy: value.canonicalPolicy,
        redirectTo: value.redirectTo,
        redirectStatusCode: value.redirectStatusCode,
        recoveryEnabled: value.recoveryEnabled,
        indexNowFileId,
        sortOrder: domains.value.items.reduce((max, domain) => Math.max(max, domain.sortOrder), -1) + 1,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      };
      await writeDomains(config, database, settleDomains(domains.value.items, [...domains.value.items, created], site.value, now), domains.version);
      return map(created);
    },
    async update(idInput: string, input: Record<string, unknown>) {
      const id = text(idInput, "domainId", 36)!;
      const domains = await readDomainsRecord(config);
      const current = domains.value.items.find((domain) => domain.id === id);
      if (!current) throw new CmsNotFoundError("CMS domain not found");
      const site = await requireOperationalSite(database, undefined, config);
      const expected = revision(input.expectedRevision);
      if (expected !== current.revision) throw new CmsConflictError("CMS domain revision conflict");
      const canonicalPolicy = input.canonicalPolicy === undefined ? current.canonicalPolicy : input.canonicalPolicy;
      const recoveryEnabled = input.recoveryEnabled ?? (canonicalPolicy === "independent" && current.recoveryEnabled);
      const value = normalizeDomain({
        ...current, ...input, canonicalPolicy, recoveryEnabled,
        redirectTo: input.redirectTo !== undefined ? input.redirectTo : canonicalPolicy === "alias" || recoveryEnabled ? current.redirectTo : null,
        redirectStatusCode: input.redirectStatusCode !== undefined ? input.redirectStatusCode : canonicalPolicy === "alias" ? current.redirectStatusCode : null,
      }, site.value.supportedLocales, current);
      if (domains.value.items.some((domain) => domain.id !== id && domain.host === value.host)) throw new CmsValidationError("Duplicate domain host");
      ensureIndependent(domains.value.items, current, value.canonicalPolicy, "The last independent CMS domain cannot be converted to an alias");
      const now = new Date().toISOString();
      const next = domains.value.items.map((domain) => domain.id === id ? {
        ...domain,
        host: value.host,
        defaultLocale: value.defaultLocale,
        canonicalPolicy: value.canonicalPolicy,
        redirectTo: value.redirectTo,
        redirectStatusCode: value.redirectStatusCode,
        recoveryEnabled: value.recoveryEnabled,
        revision: domain.revision + 1,
        updatedAt: now,
      } : domain);
      const indexNowFileId = await optionalIndexNowFile(database, id, value.canonicalPolicy, input.indexNowFileId, current.indexNowFileId);
      const saved = settleDomains(domains.value.items, next.map((domain) => domain.id === id ? { ...domain, indexNowFileId } : domain), site.value, now);
      await writeDomains(config, database, saved, domains.version);
      return map(saved.find((domain) => domain.id === id)!);
    },
    async reorder(idsInput: readonly string[]) {
      await requireOperationalSite(database, undefined, config);
      const ids = idsInput.map((id) => text(id, "domainId", 36)!);
      const domains = await readDomainsRecord(config);
      const items = domains.value.items;
      const byId = new Map(items.map((domain) => [domain.id, domain]));
      if (ids.length !== items.length || new Set(ids).size !== ids.length || ids.some((id) => !byId.has(id))) {
        throw new CmsValidationError("Domain order must include every domain once");
      }
      const now = new Date().toISOString();
      const next = ids.map((id, sortOrder) => {
        const current = byId.get(id)!;
        if (current.sortOrder === sortOrder) return current;
        return { ...current, sortOrder, revision: current.revision + 1, updatedAt: now };
      });
      if (next.some((domain, index) => domain !== items[index])) await writeDomains(config, database, next, domains.version);
      return { items: next.map(map) };
    },
    async delete(idInput: string, expectedInput: unknown) {
      const id = text(idInput, "domainId", 36)!;
      const expected = revision(expectedInput);
      const domains = await readDomainsRecord(config);
      const current = domains.value.items.find((domain) => domain.id === id);
      if (!current) throw new CmsNotFoundError("CMS domain not found");
      const site = await requireOperationalSite(database, undefined, config);
      if (current.revision !== expected) throw new CmsConflictError("CMS domain revision conflict");
      await assertCmsDomainUnreferenced(database, config, id);
      ensureIndependent(domains.value.items, current, "alias", "The last independent CMS domain cannot be deleted");
      const now = new Date().toISOString();
      await writeDomains(config, database, settleDomains(domains.value.items, domains.value.items.filter((domain) => domain.id !== id), site.value, now), domains.version);
      return { id, deleted: true as const };
    },
  };
}

export async function assertCmsDomainUnreferenced(database: Database, config: Config, domainId: string) {
  const db = orm(database);
  if (await db.table("cms_files").select("id").where("domain_id", domainId).limit(1).first()) {
    throw new CmsValidationError("CMS domain is referenced by related resources");
  }
  const site = await readSiteRecord(config);
  if (site?.value.injections.some((item) => item.domainId === domainId)) {
    throw new CmsValidationError("CMS domain is referenced by related resources");
  }
}

async function writeDomains(config: Config, database: Database, items: readonly DomainDocument[], version: number) {
  const plan = await config.prepareSet(
    cmsSiteDomainsConfigKey,
    { value: { items: items.map((item) => ({ ...item })) } as JsonValue, visibility: "private" },
    "admin",
    version >= 1 ? version : undefined,
  );
  const plans = version >= 1 ? [plan] : [config.prepareLiveGuard(cmsSiteDomainsConfigKey), plan];
  try {
    await commitConfigPlans(database, plans);
  } catch (error) {
    if (version < 1 && error instanceof CmsConflictError) throw new CmsConflictError("CMS domain revision conflict");
    throw error;
  }
}

function ensureIndependent(items: readonly DomainDocument[], current: DomainDocument, nextPolicy: DomainDocument["canonicalPolicy"], message: string) {
  if (!canonicalPolicyPublishes(current.canonicalPolicy) || canonicalPolicyPublishes(nextPolicy)) return;
  if (!items.some((domain) => domain.id !== current.id && canonicalPolicyPublishes(domain.canonicalPolicy))) throw new CmsValidationError(message);
}

function revision(value: unknown) {
  return integer(value, "expectedRevision", 1);
}

function map(domain: DomainDocument) {
  return {
    id: domain.id,
    siteId: cmsSiteOwnerId,
    host: domain.host,
    defaultLocale: domain.defaultLocale,
    canonicalPolicy: domain.canonicalPolicy,
    redirectTo: domain.redirectTo,
    redirectStatusCode: domain.redirectStatusCode,
    recoveryEnabled: domain.recoveryEnabled,
    indexNowFileId: domain.indexNowFileId,
    sortOrder: domain.sortOrder,
    revision: domain.revision,
    createdAt: domain.createdAt,
    updatedAt: domain.updatedAt,
  };
}

async function optionalIndexNowFile(
  database: Database,
  domainId: string,
  policy: CmsCanonicalPolicy,
  value: unknown,
  current: string | null,
) {
  if (!canonicalPolicyPublishes(policy)) return null;
  if (value === undefined) return current;
  if (value === null) return null;
  const fileId = text(value, "indexNowFileId", 36)!;
  await requireIndexNowKey(database, domainId, fileId);
  return fileId;
}

export async function detachIndexNowFile(database: Database, fileId: string, domainId?: string | null) {
  const config = cmsConfigFrom(database);
  const domains = await readDomainsRecord(config);
  const now = new Date().toISOString();
  let changed = false;
  const next = domains.value.items.map((domain) => {
    if (domain.indexNowFileId !== fileId) return domain;
    const keep = domainId === null || domainId === domain.id;
    if (domainId !== undefined && keep) return domain;
    changed = true;
    return { ...domain, indexNowFileId: null, revision: domain.revision + 1, updatedAt: now };
  });
  if (changed) await writeDomains(config, database, next, domains.version);
}
