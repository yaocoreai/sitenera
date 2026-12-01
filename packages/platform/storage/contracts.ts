export type StorageObject = Readonly<{
  key: string;
  body: ReadableStream<Uint8Array> | null;
  size?: number;
  contentType?: string;
  etag?: string;
  checksumSha256?: string;
}>;

export type StoragePutOptions = Readonly<{
  contentType?: string;
  metadata?: Readonly<Record<string, string>>;
  sizeBytes?: number;
  ifAbsent?: boolean;
}>;

export type StorageListResult = Readonly<{
  objects: readonly Readonly<{ key: string; size?: number; etag?: string }>[];
  cursor?: string;
  truncated: boolean;
}>;

export type StorageSignedRequest = Readonly<{
  method: "GET" | "PUT";
  url: string;
  headers?: Readonly<Record<string, string>>;
}>;

export type ObjectStorageCapabilities = Readonly<{
  signedPut: boolean;
  signedUploadPart: boolean;
  signedGet: boolean;
}>;

export interface ObjectStorage {
  close?(): void | Promise<void>;
  capabilities?(): ObjectStorageCapabilities | Promise<ObjectStorageCapabilities>;
  get(key: string): Promise<StorageObject | null>;
  put(
    key: string,
    value: BodyInit | null,
    options?: StoragePutOptions,
  ): Promise<Readonly<{ etag?: string }>>;
  delete(key: string): Promise<void>;
  list(
    options?: Readonly<{ prefix?: string; cursor?: string; limit?: number }>,
  ): Promise<StorageListResult>;
  createMultipart?(
    key: string,
    options?: StoragePutOptions,
  ): Promise<Readonly<{ uploadId: string }>>;
  uploadPart?(
    key: string,
    uploadId: string,
    partNumber: number,
    value: BodyInit,
  ): Promise<Readonly<{ etag: string }>>;
  completeMultipart?(
    key: string,
    uploadId: string,
    parts: readonly Readonly<{ partNumber: number; etag: string }>[],
  ): Promise<Readonly<{ etag?: string }>>;
  abortMultipart?(key: string, uploadId: string): Promise<void>;
  signPut?(
    key: string,
    expiresInSeconds: number,
    options?: StoragePutOptions,
  ): Promise<StorageSignedRequest>;
  signUploadPart?(
    key: string,
    uploadId: string,
    partNumber: number,
    expiresInSeconds: number,
    sizeBytes?: number,
  ): Promise<StorageSignedRequest>;
  signGet?(
    key: string,
    expiresInSeconds: number,
    options?: Readonly<{ contentType?: string; disposition?: string }>,
  ): Promise<StorageSignedRequest>;
}

export async function readObjectStorageCapabilities(
  storage: ObjectStorage,
): Promise<ObjectStorageCapabilities> {
  const declared = await storage.capabilities?.();
  return (
    declared ?? {
      signedPut: Boolean(storage.signPut),
      signedUploadPart: Boolean(storage.signUploadPart),
      signedGet: Boolean(storage.signGet),
    }
  );
}
