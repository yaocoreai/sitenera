export function managedFilePublishedAddress(file: {
  visibility?: string | null;
  deliveryPath?: string | null;
  publishedUrl?: string | null;
}) {
  if (file.visibility !== "public") return "";
  const published = file.publishedUrl?.trim() ?? "";
  if (published) return published;
  const deliveryPath = file.deliveryPath?.trim().replace(/^\/+/, "") ?? "";
  if (!deliveryPath || deliveryPath.split("/").some((part) => !part || part === "." || part === "..")) return "";
  const path = deliveryPath.split("/").map((segment) => encodeURIComponent(segment)).join("/");
  return `/storage/${path}`;
}
