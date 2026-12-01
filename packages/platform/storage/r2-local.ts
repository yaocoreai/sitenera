import type { ObjectStorage } from "./contracts.ts";
import { isR2Bucket } from "./r2-contracts.ts";
import { readAppKey, readServiceOrigins } from "@platform/environment/read.ts";
import { decodeLocalR2UploadTarget, encodeLocalR2UploadTarget, signLocalR2UploadTarget, verifyLocalR2UploadTarget, type LocalR2UploadTarget } from "./r2-local-signature.ts";

declare const FixedLengthStream: new (length: number) => { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };
export const localR2UploadPath = "/_/public/storage/local-upload";
const localEnvironments = new WeakMap<object, Map<string, Readonly<Record<string, unknown>>>>();

export function localR2Environment(environment: Readonly<Record<string, unknown>>, origin: string) {
  let origins = localEnvironments.get(environment);
  if (!origins) { origins = new Map(); localEnvironments.set(environment, origins); }
  let local = origins.get(origin);
  if (!local) {
    const admin = new URL(origin); admin.port = "3001";
    local = { ...environment, STORAGE_LOCAL_UPLOAD_ORIGIN: origin, SERVICE_ORIGINS: [...new Set([...readServiceOrigins(environment), origin, admin.origin])].join(",") };
    origins.set(origin, local);
  }
  return local;
}

export function createLocalR2UploadSigner(
  origin: string,
  secret: string,
  prepareWrite?: (key: string) => Promise<string>,
): Pick<ObjectStorage, "signPut" | "signUploadPart"> {
  const target = async (value: LocalR2UploadTarget) => {
    const url = new URL(localR2UploadPath, origin);
    url.searchParams.set("target", encodeLocalR2UploadTarget(value));
    url.searchParams.set("signature", await signLocalR2UploadTarget(value, secret));
    return { method: "PUT" as const, url: url.toString(), ...(value.contentType ? { headers: { "content-type": value.contentType } } : {}) };
  };
  const expiresAt = (seconds: number) => {
    if (!Number.isSafeInteger(seconds) || seconds <= 0) throw new Error("Invalid local R2 signed URL expiry");
    return Math.floor(Date.now() / 1000) + Math.min(seconds, 604800);
  };
  return {
    signPut: async (key, expires, options) => {
      const expiry = expiresAt(expires);
      const writeId = await prepareWrite?.(key);
      return target({ key, expiresAt: expiry, ...options, ...(writeId === undefined ? {} : { writeId }) });
    },
    signUploadPart: (key, uploadId, partNumber, expires, sizeBytes) => target({ key, uploadId, partNumber, expiresAt: expiresAt(expires), ...(sizeBytes === undefined ? {} : { sizeBytes }) }),
  };
}

export async function receiveLocalR2Upload(request: Request, environment: Readonly<Record<string, unknown>>) {
  const headers = new Headers();
  const origin = request.headers.get("origin");
  if (origin && readServiceOrigins(environment).includes(origin)) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-methods", "PUT,OPTIONS");
    headers.set("access-control-allow-headers", "content-type");
    headers.set("access-control-expose-headers", "etag");
    headers.set("vary", "Origin");
  }
  const fail = async (status: number, error: string) => {
    if (request.body && !request.bodyUsed) {
      await request.body.pipeTo(new WritableStream()).catch(() => undefined);
    }
    return Response.json({ error }, { status, headers });
  };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "PUT") return fail(404, "not_found");
  const bucket = environment.STORAGE;
  const secret = readAppKey(environment);
  if (!isR2Bucket(bucket) || !secret) return fail(503, "local_storage_unavailable");
  try {
    const url = new URL(request.url);
    const target = decodeLocalR2UploadTarget(url.searchParams.get("target"));
    if (!await verifyLocalR2UploadTarget(target, url.searchParams.get("signature") ?? "", secret)) return fail(403, "invalid_upload_target");
    if (!request.body) return fail(400, "upload_body_required");
    const declaredLength = request.headers.get("content-length");
    if (target.sizeBytes !== undefined && declaredLength !== null && Number(declaredLength) !== target.sizeBytes) {
      return fail(400, "upload_size_mismatch");
    }
    const write = (body: ReadableStream<Uint8Array>) => target.uploadId
      ? bucket.resumeMultipartUpload!(target.key, target.uploadId).uploadPart(target.partNumber!, body)
      : bucket.put(target.key, body, { httpMetadata: { contentType: target.contentType }, customMetadata: target.metadata, onlyIf: new Headers({ "if-none-match": "*" }) });
    let result: Awaited<ReturnType<typeof write>>;
    if (target.sizeBytes === undefined) result = await write(request.body);
    else {
      const stream = new FixedLengthStream(target.sizeBytes);
      const abort = new AbortController();
      const pipe = request.body.pipeTo(stream.writable, { signal: abort.signal });
      void pipe.catch(() => undefined);
      try {
        result = await write(stream.readable);
        if (!result) abort.abort();
        await pipe.catch((error) => { if (result) throw error; });
      } catch (error) { abort.abort(); await pipe.catch(() => undefined); throw error; }
    }
    if (!result) return fail(412, "upload_already_exists");
    if (result.etag) headers.set("etag", result.etag);
    return new Response(null, { status: 204, headers });
  } catch { return fail(400, "invalid_upload_request"); }
}
