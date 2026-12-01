export function storageSiteContentRequest(url: URL) {
  const prefix = "/storage/";
  if (!url.pathname.startsWith(prefix)) return undefined;
  const raw = url.pathname.slice(prefix.length).replace(/\/+$/, "");
  if (!raw) return undefined;
  let deliveryPath: string;
  try {
    deliveryPath = raw.split("/").map((segment) => decodeURIComponent(segment)).join("/").replace(/\/+$/, "");
  } catch {
    return undefined;
  }
  if (!deliveryPath || deliveryPath.length > 512 || deliveryPath.split("/").some((part) => !part || part === "." || part === "..")) return undefined;
  const next = new URL(url.origin);
  next.pathname = "/_/public/storage/content";
  next.searchParams.set("deliveryPath", deliveryPath);
  return next;
}
