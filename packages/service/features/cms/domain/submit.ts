import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../../common/config/contracts.ts";
import { canonicalPolicyPublishes } from "@service/features/cms/contract/canonical-policy.ts";
import { listIndexablePublicUrls } from "../page/service.ts";
import { CmsValidationError, text } from "../shared.ts";
import { cmsConfigFrom, readDomainsRecord } from "../site/document.ts";
import { requireOperationalSite } from "../site/lifecycle.ts";
import { loadIndexNowKey, postIndexNow } from "./indexnow.ts";

export async function submitDomainIndexNow(
  database: Database,
  idsInput: readonly string[],
  config: Config = cmsConfigFrom(database),
  fetchImpl?: typeof fetch,
) {
  await requireOperationalSite(database, undefined, config);
  const ids = [...new Set(idsInput.map((id) => text(id, "domainId", 36)!))];
  if (!ids.length) throw new CmsValidationError("Choose a domain");
  const domains = await readDomainsRecord(config);
  const byId = new Map(domains.value.items.map((domain) => [domain.id, domain]));
  const results = [];
  for (const domainId of ids) {
    const domain = byId.get(domainId);
    if (!domain) {
      results.push({ domainId, host: null, outcome: "skipped" as const, reason: "missing" as const, urlCount: 0 });
      continue;
    }
    if (!canonicalPolicyPublishes(domain.canonicalPolicy)) {
      results.push({ domainId, host: domain.host, outcome: "skipped" as const, reason: "alias" as const, urlCount: 0 });
      continue;
    }
    const key = domain.indexNowFileId ? await loadIndexNowKey(database, domain.id, domain.indexNowFileId) : undefined;
    if (!key) {
      results.push({ domainId, host: domain.host, outcome: "skipped" as const, reason: "key" as const, urlCount: 0 });
      continue;
    }
    const urls = await listIndexablePublicUrls(database, domain.host);
    if (!urls.length) {
      results.push({ domainId, host: domain.host, outcome: "skipped" as const, reason: "empty" as const, urlCount: 0 });
      continue;
    }
    const posted = await postIndexNow({
      host: domain.host,
      key: key.key,
      path: key.path,
      urls,
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    });
    results.push(posted.outcome === "submitted"
      ? { domainId, host: domain.host, outcome: "submitted" as const, reason: null, urlCount: posted.urlCount }
      : { domainId, host: domain.host, outcome: "failed" as const, reason: posted.reason, urlCount: posted.urlCount });
  }
  return { results };
}
