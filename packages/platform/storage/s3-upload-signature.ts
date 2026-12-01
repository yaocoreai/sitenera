import type { ObjectStorage, StoragePutOptions } from "./contracts.ts";
import type { S3StorageConfig } from "./s3.ts";

export function createS3UploadSigner(config: S3StorageConfig): Pick<ObjectStorage, "signPut" | "signUploadPart"> {
  async function sign(key: string, expires: number, options?: StoragePutOptions, part?: { uploadId: string; partNumber: number }) {
    if (!Number.isSafeInteger(expires) || expires <= 0) throw new Error("Invalid S3 signed URL expiry");
    if (!key || key.split("/").some((segment) => segment === "." || segment === "..")) {
      throw new Error("Invalid S3 upload object key: empty key or dot path segment");
    }
    const url = new URL(config.publicEndpoint);
    if (config.forcePathStyle) url.pathname = `/${encode(config.bucket)}/${key.split("/").map(encode).join("/")}`;
    else { url.hostname = `${config.bucket}.${url.hostname}`; url.pathname = `/${key.split("/").map(encode).join("/")}`; }
    const timestamp = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const day = timestamp.slice(0, 8);
    const scope = `${day}/${config.region}/s3/aws4_request`;
    const headers: Record<string, string> = {
      host: url.host,
      ...(part ? {} : { "if-none-match": "*" }),
      ...(options?.contentType ? { "content-type": options.contentType } : {}),
      ...(options?.sizeBytes === undefined ? {} : { "content-length": String(options.sizeBytes) }),
      ...Object.fromEntries(Object.entries(options?.metadata ?? {}).map(([k, v]) => [`x-amz-meta-${k.toLowerCase()}`, v])),
    };
    const names = Object.keys(headers).sort();
    const query: Record<string, string> = {
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-Credential": `${config.accessKeyId}/${scope}`,
      "X-Amz-Date": timestamp,
      "X-Amz-Expires": String(Math.min(expires, 604800)),
      "X-Amz-SignedHeaders": names.join(";"),
      ...(part ? { uploadId: part.uploadId, partNumber: String(part.partNumber) } : {}),
    };
    const canonicalQuery = Object.entries(query).map(([k, v]) => [encode(k), encode(v)]).sort(([a], [b]) => a! < b! ? -1 : a! > b! ? 1 : 0).map(([k, v]) => `${k}=${v}`).join("&");
    const canonical = ["PUT", url.pathname, canonicalQuery, names.map((k) => `${k}:${canonicalHeaderValue(headers[k]!)}\n`).join(""), names.join(";"), "UNSIGNED-PAYLOAD"].join("\n");
    const digest = hex(await crypto.subtle.digest("SHA-256", bytes(canonical)));
    let signingKey = await hmac(bytes(`AWS4${config.secretAccessKey}`), day);
    for (const value of [config.region, "s3", "aws4_request"]) signingKey = await hmac(signingKey, value);
    const signature = hex(await hmac(signingKey, `AWS4-HMAC-SHA256\n${timestamp}\n${scope}\n${digest}`));
    url.search = `${canonicalQuery}&X-Amz-Signature=${signature}`;
    delete headers.host;
    delete headers["content-length"];
    return { method: "PUT" as const, url: url.toString(), headers };
  }
  return {
    signPut: (key, expires, options) => sign(key, expires, options),
    signUploadPart: (key, uploadId, partNumber, expires, sizeBytes) => sign(key, expires, { sizeBytes }, { uploadId, partNumber }),
  };
}
const bytes = (s: string) => new TextEncoder().encode(s);
const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
async function hmac(key: Uint8Array<ArrayBuffer> | ArrayBuffer, value: string) {
  const imported = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", imported, bytes(value));
}

function canonicalHeaderValue(value: string) {
  return value.replace(/[\r\n]/g, " ").replace(/[ \t]+/g, " ").replace(/^ | $/g, "");
}
