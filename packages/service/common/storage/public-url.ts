export function storagePublicUrl(storageKey: string, deliveryPath: string) {
  const query = new URLSearchParams({ deliveryPath });
  if (storageKey !== "default") query.set("storageKey", storageKey);
  return `/_/public/storage/content?${query}`;
}

export function storageOriginUrl(base: string, deliveryPath: string) {
  const root = base.endsWith("/") ? base.slice(0, -1) : base;
  const path = deliveryPath.split("/").map((segment) => encodeURIComponent(segment)).join("/");
  return `${root}/${path}`;
}

export function publicStorageFileUrl(base: string | undefined, storageKey: string, deliveryPath: string) {
  return base ? storageOriginUrl(base, deliveryPath) : storagePublicUrl(storageKey, deliveryPath);
}

export function publishedStorageAddress(base: string | undefined, deliveryPath: string) {
  if (base) return storageOriginUrl(base, deliveryPath);
  const path = deliveryPath.split("/").map((segment) => encodeURIComponent(segment)).join("/");
  return `/storage/${path}`;
}

const storedContentPath = "/_/public/storage/content";

export function rewriteStoredStorageUrl(url: string, base: string | undefined) {
  if (!base || !url.startsWith(storedContentPath)) return url;
  let parsed: URL;
  try {
    parsed = new URL(url, "http://storage.local");
  } catch {
    return url;
  }
  if (parsed.origin !== "http://storage.local" || parsed.pathname !== storedContentPath) return url;
  const deliveryPath = parsed.searchParams.get("deliveryPath");
  if (!deliveryPath) return url;
  return storageOriginUrl(base, deliveryPath);
}
