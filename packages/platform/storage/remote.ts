import {
  callRemoteBinaryDownload,
  callRemoteBinaryUpload,
  callRemoteJson,
  packCapabilityCall,
} from "@platform/remote/client.ts";
import type {
  ObjectStorage,
  ObjectStorageCapabilities,
  StorageListResult,
  StorageObject,
  StoragePutOptions,
  StorageSignedRequest,
} from "@platform/storage/contracts.ts";

export function openRemoteObjectStorage(
  environment: Readonly<Record<string, unknown>>,
): ObjectStorage {
  return {
    async capabilities(): Promise<ObjectStorageCapabilities> {
      return callRemoteJson<ObjectStorageCapabilities>(
        environment,
        packCapabilityCall("storage", "capabilities"),
      );
    },
    async get(key: string): Promise<StorageObject | null> {
      const downloaded = await callRemoteBinaryDownload(environment, {
        capability: "storage",
        method: "get",
        args: [key],
      });
      if (!downloaded) return null;
      return {
        key,
        body: downloaded.body,
        ...(downloaded.meta.size !== undefined
          ? { size: downloaded.meta.size }
          : {}),
        ...(downloaded.meta.contentType !== undefined
          ? { contentType: downloaded.meta.contentType }
          : {}),
        ...(downloaded.meta.etag !== undefined
          ? { etag: downloaded.meta.etag }
          : {}),
        ...(downloaded.meta.checksumSha256 !== undefined
          ? { checksumSha256: downloaded.meta.checksumSha256 }
          : {}),
      };
    },
    async put(
      key: string,
      value: BodyInit | null,
      options?: StoragePutOptions,
    ): Promise<Readonly<{ etag?: string }>> {
      const bytes = await bodyInitToUint8Array(value);
      return callRemoteBinaryUpload<Readonly<{ etag?: string }>>(
        environment,
        {
          capability: "storage",
          method: "put",
          args: options ? [key, null, options] : [key, null],
          bodyArg: 1,
        },
        bytes,
      );
    },
    async delete(key: string): Promise<void> {
      await callRemoteJson(environment, packCapabilityCall("storage", "delete", [key]));
    },
    async list(
      options?: Readonly<{ prefix?: string; cursor?: string; limit?: number }>,
    ): Promise<StorageListResult> {
      return callRemoteJson<StorageListResult>(
        environment,
        packCapabilityCall("storage", "list", options ? [options] : []),
      );
    },
    async createMultipart(
      key: string,
      options?: StoragePutOptions,
    ): Promise<Readonly<{ uploadId: string }>> {
      return callRemoteJson<Readonly<{ uploadId: string }>>(
        environment,
        packCapabilityCall(
          "storage",
          "createMultipart",
          options ? [key, options] : [key],
        ),
      );
    },
    async uploadPart(
      key: string,
      uploadId: string,
      partNumber: number,
      value: BodyInit,
    ): Promise<Readonly<{ etag: string }>> {
      const bytes = await bodyInitToUint8Array(value);
      return callRemoteBinaryUpload<Readonly<{ etag: string }>>(
        environment,
        {
          capability: "storage",
          method: "uploadPart",
          args: [key, uploadId, partNumber, null],
          bodyArg: 3,
        },
        bytes,
      );
    },
    async completeMultipart(
      key: string,
      uploadId: string,
      parts: readonly Readonly<{ partNumber: number; etag: string }>[],
    ): Promise<Readonly<{ etag?: string }>> {
      return callRemoteJson<Readonly<{ etag?: string }>>(
        environment,
        packCapabilityCall("storage", "completeMultipart", [key, uploadId, parts]),
      );
    },
    async abortMultipart(key: string, uploadId: string): Promise<void> {
      await callRemoteJson(
        environment,
        packCapabilityCall("storage", "abortMultipart", [key, uploadId]),
      );
    },
    async signPut(
      key: string,
      expiresInSeconds: number,
      options?: StoragePutOptions,
    ): Promise<StorageSignedRequest> {
      return callRemoteJson<StorageSignedRequest>(
        environment,
        packCapabilityCall(
          "storage",
          "signPut",
          options ? [key, expiresInSeconds, options] : [key, expiresInSeconds],
        ),
      );
    },
    async signUploadPart(
      key: string,
      uploadId: string,
      partNumber: number,
      expiresInSeconds: number,
      sizeBytes?: number,
    ): Promise<StorageSignedRequest> {
      return callRemoteJson<StorageSignedRequest>(
        environment,
        packCapabilityCall("storage", "signUploadPart", [
          key,
          uploadId,
          partNumber,
          expiresInSeconds,
          ...(sizeBytes === undefined ? [] : [sizeBytes]),
        ]),
      );
    },
    async signGet(
      key: string,
      expiresInSeconds: number,
      options?: Readonly<{ contentType?: string; disposition?: string }>,
    ): Promise<StorageSignedRequest> {
      return callRemoteJson<StorageSignedRequest>(
        environment,
        packCapabilityCall(
          "storage",
          "signGet",
          options ? [key, expiresInSeconds, options] : [key, expiresInSeconds],
        ),
      );
    },
  };
}

async function bodyInitToUint8Array(value: BodyInit | null): Promise<Uint8Array> {
  if (value === null) return new Uint8Array(0);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (typeof value === "string") {
    return new TextEncoder().encode(value);
  }
  const response = new Response(value);
  return new Uint8Array(await response.arrayBuffer());
}
