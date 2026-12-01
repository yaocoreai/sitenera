import { readServiceOrigins } from "@platform/environment/read.ts";
import { filesystemUploadSecret, openFilesystemStorage } from "./filesystem.ts";
import { decodeLocalR2UploadTarget, verifyLocalR2UploadTarget } from "./r2-local-signature.ts";

export async function receiveFilesystemUpload(request: Request, environment: Readonly<Record<string, unknown>>) {
  const headers = new Headers({ vary: "Origin" });
  const origin = request.headers.get("origin");
  if (origin && readServiceOrigins(environment).includes(origin)) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-methods", "PUT,OPTIONS");
    headers.set("access-control-allow-headers", "content-type");
    headers.set("access-control-expose-headers", "etag");
  }
  const fail = async (status: number, error: string) => {
    if (request.body && !request.bodyUsed) await request.body.cancel().catch(() => undefined);
    return Response.json({ error }, { status, headers });
  };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "PUT") return fail(405, "method_not_allowed");

  const url = new URL(request.url);
  const target = decodeTarget(url.searchParams.get("target"));
  if (!target || !await verifyLocalR2UploadTarget(target, url.searchParams.get("signature") ?? "", filesystemUploadSecret(environment))) {
    return fail(403, "invalid_upload_target");
  }
  if (!request.body) return fail(400, "upload_body_required");
  const length = request.headers.get("content-length");
  if (target.sizeBytes !== undefined && length !== null && Number(length) !== target.sizeBytes) {
    return fail(400, "upload_size_mismatch");
  }
  const storage = openFilesystemStorage(environment);
  try {
    const result = target.uploadId
      ? await storage.uploadPart(target.key, target.uploadId, target.partNumber!, request.body, target.sizeBytes)
      : await storage.receiveWrite(target.key, target.writeId!, request.body, target);
    if (result.etag) headers.set("etag", result.etag);
    return new Response(null, { status: 204, headers });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return fail(412, "upload_already_exists");
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fail(404, "upload_not_found");
    if (error instanceof RangeError) return fail(400, "upload_size_mismatch");
    throw error;
  }
}

function decodeTarget(value: string | null) {
  try {
    const target = decodeLocalR2UploadTarget(value);
    const valid = target.uploadId ? target.partNumber && !target.writeId : target.writeId && !target.partNumber;
    return valid ? target : undefined;
  } catch {
    return undefined;
  }
}
