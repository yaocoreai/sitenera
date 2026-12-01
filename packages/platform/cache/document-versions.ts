import { documentGenerationKey, htmlDocumentGenerationKey, localeRoutingCacheGenerationKey, pageDocumentPathGenerationKey } from "@platform/http/cache-control.ts";

export const documentVersionPrefix = "docv:";
const pathPrefix = pageDocumentPathGenerationKey("", "")!;
const htmlPathPrefix = htmlDocumentGenerationKey + ":";
const siteKeys = { entries: documentGenerationKey, routing: localeRoutingCacheGenerationKey, html: htmlDocumentGenerationKey };
const siteFields = new Map(Object.entries(siteKeys).map(([field, key]) => [key, field]));
type Namespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string, init?: RequestInit): Promise<Response> };
};

export function documentVersionEpoch(value: unknown) {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !/^[a-z0-9-]{1,12}$/.test(value)) throw new Error("Invalid CLOUDFLARE_DOCUMENT_VERSION_EPOCH");
  return value;
}

export function documentVersionAddress(epoch: string, logical: string) {
  const scope = documentVersionPrefix + epoch + ":";
  const field = siteFields.get(logical);
  if (field) return { key: scope + "site", field };
  if (logical.startsWith(pathPrefix)) return { key: scope + "p:" + logical.slice(pathPrefix.length), field: "payload" };
  if (logical.startsWith(htmlPathPrefix)) return { key: scope + "p:" + logical.slice(htmlPathPrefix.length), field: "html" };
}

export function documentVersionLogicalKeys(physical: string, epoch: string): Readonly<Record<string, string>> {
  const prefix = documentVersionPrefix + epoch + ":";
  if (physical === prefix + "site") return siteKeys;
  const path = prefix + "p:";
  if (!physical.startsWith(path) || physical.length === path.length) return {};
  const address = physical.slice(path.length);
  return { payload: pathPrefix + address, html: htmlPathPrefix + address };
}

export function parseDocumentVersionRecord(raw: string | null) {
  if (raw === null) return {} as Record<string, string | null>;
  const fields: unknown = JSON.parse(raw);
  if (!fields || typeof fields !== "object" || Array.isArray(fields) ||
    Object.values(fields).some(value => value !== null && typeof value !== "string")) {
    throw new Error("Invalid packed document version record");
  }
  return fields as Record<string, string | null>;
}

export function openDocumentVersionPublisher(environment: Readonly<Record<string, unknown>>) {
  const namespace = environment.DOCUMENT_VERSION_PUBLICATION as Namespace | undefined;
  if (typeof namespace?.idFromName !== "function" || typeof namespace.get !== "function") {
    throw new Error("DOCUMENT_VERSION_PUBLICATION binding is not configured");
  }
  return async (key: string, field: string, value: string | null) => {
    const publisher = namespace.get(namespace.idFromName(key));
    const address = new URL("https://document-version.internal/");
    const deadline = Date.now() + 8000;
    let response = await publisher.fetch(address.href, {
      method: "POST", body: JSON.stringify({ key, field, value }),
    });
    while (response.status === 202) {
      const pending = await response.json() as { requested: number; nextWriteAt: number };
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("Document version is awaiting publication");
      await new Promise(resolve => setTimeout(resolve, Math.min(remaining, Math.max(25, pending.nextWriteAt - Date.now()))));
      address.searchParams.set("requested", String(pending.requested));
      response = await publisher.fetch(address.href);
    }
    await response.body?.cancel();
    if (response.status !== 204) throw new Error(`Document version publication failed: ${response.status}`);
  };
}
