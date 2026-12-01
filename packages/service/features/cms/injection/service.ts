import {
  cmsConsentPurposes,
  cmsDocumentInjectionPlacements,
  cmsInjectionStatuses,
  type CmsConsentPurpose,
  type CmsDocumentInjectionPlacement,
  type CmsInjectionStatus,
} from "@service/features/cms/contract/document-injection.ts";
import { validInjectionMarkup } from "./markup.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../../common/config/contracts.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError, integer, text, uuid } from "../shared.ts";
import {
  cmsConfigFrom,
  cmsInjectionConfigKey,
  cmsSiteOwnerId,
  cmsSiteConfigKey,
  commitConfigPlans,
  readDomainsRecord,
  readSiteRecord,
  readVersioned,
  siteDocumentValue,
  type InjectionBody,
  type InjectionIndexEntry,
  type SiteDocument,
} from "../site/document.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";

const placements: readonly CmsDocumentInjectionPlacement[] = cmsDocumentInjectionPlacements;
const purposes: readonly CmsConsentPurpose[] = cmsConsentPurposes;
type Placement = CmsDocumentInjectionPlacement;
type Purpose = CmsConsentPurpose;
type Snippet = Readonly<{ placement: Placement; code: string; sandbox: boolean }>;
type Subscription = Readonly<{ code: string }>;

export function createCmsInjectionService(database: Database, config: Config = cmsConfigFrom(database)) {
  return {
    async list(_siteId?: string) {
      const site = await readSiteRecord(config);
      if (!site) throw new CmsNotFoundError("CMS site not found");
      const indexes = [...site.value.injections].sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id));
      const documents = await Promise.all(indexes.map(async (index) => {
        const body = await readVersioned(config, cmsInjectionConfigKey(index.id), parseInjectionBody);
        return body ? mapAdmin(index, body.value, body.version) : undefined;
      }));
      return documents.flatMap((item) => item ? [item] : []);
    },
    async get(idInput: string) {
      const id = uuid(idInput, "injectionId");
      const site = await readSiteRecord(config);
      const index = site?.value.injections.find((item) => item.id === id);
      if (!site || !index) return undefined;
      const body = await readVersioned(config, cmsInjectionConfigKey(id), parseInjectionBody);
      return body ? mapAdmin(index, body.value, body.version) : undefined;
    },
    async create(_siteId: string | undefined, input: Record<string, unknown>) {
      const site = await requireOperationalSite(database, undefined, config);
      const domainId = optionalUuid(input.domainId, "domainId");
      await requireDomain(config, domainId);
      const value = normalizeInjection(input);
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const index: InjectionIndexEntry = { id, domainId, status: value.status as InjectionIndexEntry["status"], sortOrder: value.sortOrder };
      const body = injectionBody(value, now, now);
      await writeInjection(config, database, { ...site.value, injections: [...site.value.injections, index], updatedAt: now }, site.version, id, body, 0);
      return required(await this.get(id));
    },
    async update(idInput: string, input: Record<string, unknown>) {
      const id = uuid(idInput, "injectionId");
      const site = await readSiteRecord(config);
      const current = site?.value.injections.find((item) => item.id === id);
      if (!site || !current) throw new CmsNotFoundError("CMS document injection not found");
      await requireOperationalSite(database, undefined, config);
      const body = await readVersioned(config, cmsInjectionConfigKey(id), parseInjectionBody);
      if (!body) throw new CmsNotFoundError("CMS document injection not found");
      const expected = revision(input.expectedRevision);
      if (expected !== body.version) throw new CmsConflictError("CMS document injection revision conflict");
      const domainId = input.domainId === undefined ? current.domainId : optionalUuid(input.domainId, "domainId");
      await requireDomain(config, domainId);
      const value = normalizeInjection({
        remark: input.remark === undefined ? body.value.remark : input.remark,
        snippets: input.snippets ?? body.value.snippets,
        subscriptions: input.subscriptions ?? body.value.subscriptions,
        requiredConsent: input.requiredConsent ?? body.value.requiredConsent,
        status: input.status ?? current.status,
        sortOrder: input.sortOrder ?? current.sortOrder,
      });
      const now = new Date().toISOString();
      const index: InjectionIndexEntry = { id, domainId, status: value.status as InjectionIndexEntry["status"], sortOrder: value.sortOrder };
      await writeInjection(
        config,
        database,
        { ...site.value, injections: site.value.injections.map((item) => item.id === id ? index : item), updatedAt: now },
        site.version,
        id,
        injectionBody(value, body.value.createdAt, now),
        body.version,
      );
      return required(await this.get(id));
    },
    async delete(idInput: string, expectedInput: unknown) {
      const id = uuid(idInput, "injectionId");
      const expected = revision(expectedInput);
      const site = await readSiteRecord(config);
      const current = site?.value.injections.find((item) => item.id === id);
      if (!site || !current) throw new CmsNotFoundError("CMS document injection not found");
      await requireOperationalSite(database, undefined, config);
      const body = await readVersioned(config, cmsInjectionConfigKey(id), parseInjectionBody);
      if (!body || body.version !== expected) throw new CmsConflictError("CMS document injection revision conflict");
      const now = new Date().toISOString();
      const plan = await config.prepareSet(cmsSiteConfigKey, {
        value: siteDocumentValue({ ...site.value, injections: site.value.injections.filter((item) => item.id !== id), updatedAt: now }),
        visibility: "private",
      }, "admin", site.version);
      const bodyPlan = await config.prepareDelete(cmsInjectionConfigKey(id), "admin", expected);
      await commitConfigPlans(database, [plan, bodyPlan]);
      return { id, deleted: true as const };
    },
  };
}

async function writeInjection(config: Config, database: Database, site: SiteDocument, siteVersion: number, id: string, body: InjectionBody, bodyVersion: number) {
  await commitConfigPlans(database, [
    await config.prepareSet(cmsSiteConfigKey, { value: siteDocumentValue(site), visibility: "private" }, "admin", siteVersion),
    await config.prepareSet(cmsInjectionConfigKey(id), { value: { ...body }, visibility: "private" }, "admin", bodyVersion >= 1 ? bodyVersion : undefined),
  ]);
}

function injectionBody(value: ReturnType<typeof normalizeInjection>, createdAt: string, updatedAt: string): InjectionBody {
  return {
    remark: value.remark,
    snippets: value.snippets as unknown as JsonValue,
    subscriptions: value.subscriptions as unknown as JsonValue,
    requiredConsent: value.requiredConsent as unknown as JsonValue,
    createdAt,
    updatedAt,
  };
}

function parseInjectionBody(value: JsonValue): InjectionBody | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, JsonValue>;
  if (!Array.isArray(record.snippets)) return undefined;
  return {
    remark: typeof record.remark === "string" ? record.remark : null,
    snippets: record.snippets,
    subscriptions: Array.isArray(record.subscriptions) ? record.subscriptions : [],
    requiredConsent: Array.isArray(record.requiredConsent) ? record.requiredConsent : [],
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date(0).toISOString(),
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : new Date(0).toISOString(),
  };
}

async function requireDomain(config: Config, domainId: string | null) {
  if (!domainId) return;
  const domains = await readDomainsRecord(config);
  if (!domains.value.items.some((domain) => domain.id === domainId)) {
    throw new CmsConflictError("CMS document injection domain must belong to the site");
  }
}

function mapAdmin(index: InjectionIndexEntry, body: InjectionBody, version: number) {
  return {
    id: index.id,
    siteId: cmsSiteOwnerId,
    domainId: index.domainId,
    remark: body.remark,
    snippets: body.snippets as Snippet[],
    subscriptions: body.subscriptions as Subscription[],
    requiredConsent: body.requiredConsent as Purpose[],
    status: index.status,
    sortOrder: index.sortOrder,
    revision: version,
    createdAt: body.createdAt,
    updatedAt: body.updatedAt,
  };
}

export function normalizeInjection(input: Record<string, unknown>) {
  const snippets = normalizeSnippets(input.snippets);
  const subscriptions = normalizeSubscriptions(input.subscriptions);
  if (!Array.isArray(input.requiredConsent) || input.requiredConsent.length > 4) throw new CmsValidationError("Invalid requiredConsent");
  const requiredConsent = [...new Set(input.requiredConsent.map(String))] as Purpose[];
  if (requiredConsent.length !== input.requiredConsent.length || requiredConsent.some((item) => !purposes.includes(item))) {
    throw new CmsValidationError("Invalid requiredConsent");
  }
  const next = input.status ?? "active";
  if (typeof next !== "string" || !(cmsInjectionStatuses as readonly string[]).includes(next)) throw new CmsValidationError("Invalid status");
  const status = next as CmsInjectionStatus;
  return {
    remark: input.remark === undefined || input.remark === null || input.remark === "" ? null : text(input.remark, "remark", 500)!,
    snippets,
    subscriptions,
    requiredConsent,
    status,
    sortOrder: input.sortOrder === undefined ? 0 : integer(input.sortOrder, "sortOrder"),
  };
}

function normalizeSnippets(input: unknown): Snippet[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 16) throw new CmsValidationError("Invalid snippets");
  return input.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new CmsValidationError(`Invalid snippets.${index}`);
    const record = item as Record<string, unknown>;
    if (!placements.includes(record.placement as Placement)) throw new CmsValidationError(`Invalid snippets.${index}.placement`);
    const code = text(record.code, `snippets.${index}.code`, 200_000)!;
    assertInjectionCode(code);
    if (!validInjectionMarkup(code)) throw new CmsValidationError("Injection snippets must contain complete, properly nested HTML tags without text outside them");
    return { placement: record.placement as Placement, code, sandbox: record.sandbox === true };
  });
}

function normalizeSubscriptions(input: unknown): Subscription[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > 16) throw new CmsValidationError("Invalid subscriptions");
  return input.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new CmsValidationError(`Invalid subscriptions.${index}`);
    const record = item as Record<string, unknown>;
    const code = text(record.code, `subscriptions.${index}.code`, 200_000)!;
    assertInjectionCode(code);
    assertSubscriptionCode(code);
    return { code };
  });
}

function assertInjectionCode(code: string) {
  // Snippets are raw HTML (Fragment set:html) and may include <script>...</script> install tags.
  // Block comments can sit between tokens (`document./*x*/write`); strip before matching.
  // Line comments stay in-source so protocol-relative URLs (`//cdn...`) are not destroyed;
  // the write/with patterns allow `//...\n` gaps instead.
  const normalized = code.replace(/\/\*[\s\S]*?\*\//g, " ");
  if (
    /<\/?(?:html|head|body)(?![a-z])/i.test(normalized) ||
    /document(?:\s|\/\/[^\n]*\n)*(?:\?\.|\.)(?:\s|\/\/[^\n]*\n)*write(?:ln)?\b/i.test(normalized) ||
    /document(?:\s|\/\/[^\n]*\n)*(?:\?\.(?:\s|\/\/[^\n]*\n)*)?\[(?:\s|\/\/[^\n]*\n)*['"`]write(?:ln)?['"`](?:\s|\/\/[^\n]*\n)*\]/i.test(normalized) ||
    /\bwith(?:\s|\/\/[^\n]*\n)*\(/i.test(normalized)
  ) {
    throw new CmsValidationError("Injection code cannot contain document elements, document.write/writeln, or with()");
  }
}

function assertSubscriptionCode(code: string) {
  // Subscriptions are wrapped in <script>; any script markup would nest or close the host tag.
  if (/<script/i.test(code) || /<\/script/i.test(code)) {
    throw new CmsValidationError("Subscription code cannot contain script tags");
  }
}

function optionalUuid(value: unknown, field: string) {
  return value === undefined || value === null || value === "" ? null : uuid(value, field);
}

function revision(value: unknown) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1) throw new CmsValidationError("Invalid expectedRevision");
  return result;
}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("CMS document injection result is missing");
  return value;
}
