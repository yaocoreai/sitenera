import { readR2Upload } from "@platform/environment/read.ts";
import type {
  ObjectStorage,
  StoragePutOptions,
} from "@platform/storage/contracts.ts";
import type { S3StorageConfig } from "./s3.ts";
import { createS3UploadSigner } from "./s3-upload-signature.ts";

import { isR2Bucket, type R2Bucket, type R2Object } from "./r2-contracts.ts";
import { createLocalR2UploadSigner } from "./r2-local.ts";
import { readAppKey, readOptionalString } from "@platform/environment/read.ts";
export { isR2Bucket } from "./r2-contracts.ts";

export function openR2Storage(environment: Readonly<Record<string, unknown>>): ObjectStorage {
  const bucket = environment.STORAGE;
  if (!isR2Bucket(bucket)) throw new Error("STORAGE binding is not configured");
  const localOrigin = readOptionalString(environment.STORAGE_LOCAL_UPLOAD_ORIGIN, "STORAGE_LOCAL_UPLOAD_ORIGIN");
  if (localOrigin) {
    const secret = readAppKey(environment);
    if (!secret) throw new Error("APP_KEY is required for local R2 uploads");
    return createR2Storage(bucket, undefined, createLocalR2UploadSigner(localOrigin, secret));
  }
  return createR2Storage(bucket, readR2Upload(environment));
}

export function createR2Storage(
  bucket: R2Bucket,
  upload?: S3StorageConfig,
  localSigner?: Pick<ObjectStorage, "signPut" | "signUploadPart">,
): ObjectStorage {
  const multipart =
    bucket.createMultipartUpload && bucket.resumeMultipartUpload
      ? {
          createMultipart: async (key: string, options?: StoragePutOptions) => ({
            uploadId: (await bucket.createMultipartUpload!(key, metadata(options))).uploadId,
          }),
          uploadPart: (key: string, uploadId: string, partNumber: number, body: BodyInit) =>
            bucket.resumeMultipartUpload!(key, uploadId).uploadPart(partNumber, body),
          completeMultipart: (
            key: string,
            uploadId: string,
            parts: readonly Readonly<{ partNumber: number; etag: string }>[],
          ) => bucket.resumeMultipartUpload!(key, uploadId).complete(parts),
          abortMultipart: (key: string, uploadId: string) =>
            bucket.resumeMultipartUpload!(key, uploadId).abort(),
        }
      : {};
  const direct = localSigner ?? directUpload(upload);
  return {
    capabilities: () => ({
      signedPut: Boolean(direct.signPut),
      signedUploadPart: Boolean(direct.signUploadPart),
      signedGet: false,
    }),
    async get(key) {
      const object = await bucket.get(key);
      return (
        object && {
          key: object.key,
          body: object.body,
          size: object.size,
          etag: object.etag,
          contentType: object.httpMetadata?.contentType,
          checksumSha256: sha256(object),
        }
      );
    },
    async put(key, body, options) {
      const result = await bucket.put(key, body, { ...metadata(options), ...(options?.ifAbsent ? { onlyIf: new Headers({ "If-None-Match": "*" }) } : {}) });
      if (!result) throw new Error("R2 object write failed");
      return result;
    },
    delete: (key) => bucket.delete(key),
    list: (options) => bucket.list(options),
    ...multipart,
    ...direct,
  };
}

function directUpload(config: S3StorageConfig | undefined): Partial<Pick<ObjectStorage, "signPut" | "signUploadPart">> {
  if (!config) return {};
  return createS3UploadSigner(config);
}

function metadata(options?: StoragePutOptions) {
  return {
    ...(options?.contentType ? { httpMetadata: { contentType: options.contentType } } : {}),
    ...(options?.metadata ? { customMetadata: options.metadata } : {}),
  };
}

function sha256(object: R2Object) {
  const checksum = object.checksums?.sha256;
  if (checksum) {
    const bytes = checksum instanceof Uint8Array ? checksum : new Uint8Array(checksum);
    if (bytes.byteLength === 32) {
      return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    }
  }
  return undefined;
}
