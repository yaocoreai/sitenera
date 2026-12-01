export type R2Object = Readonly<{
  key: string;
  body: ReadableStream<Uint8Array> | null;
  size?: number;
  etag?: string;
  httpMetadata?: Readonly<{ contentType?: string }>;
  customMetadata?: Readonly<Record<string, string>>;
  checksums?: Readonly<{ sha256?: ArrayBuffer | Uint8Array }>;
}>;

type R2ObjectMetadata = Omit<R2Object, "body"> & Readonly<{ body?: never }>;

export type R2Bucket = Readonly<{
  head?(key: string): Promise<R2ObjectMetadata | null>;
  get(key: string, options?: Readonly<{ range?: { offset: number; length?: number }; onlyIf?: { etagDoesNotMatch: string } }>): Promise<R2Object | null>;
  put(
    key: string,
    value: BodyInit | null,
    options?: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<{ etag?: string }> | null>;
  delete(key: string): Promise<void>;
  list(options?: Readonly<{ prefix?: string; cursor?: string; limit?: number }>): Promise<
    Readonly<{
      objects: readonly Readonly<{ key: string; size?: number; etag?: string }>[];
      cursor?: string;
      truncated: boolean;
    }>
  >;
  createMultipartUpload?(
    key: string,
    options?: Readonly<Record<string, unknown>>,
  ): Promise<R2MultipartUpload>;
  resumeMultipartUpload?(key: string, uploadId: string): R2MultipartUpload;
}>;

type R2MultipartUpload = Readonly<{
  uploadId: string;
  uploadPart(partNumber: number, value: BodyInit): Promise<Readonly<{ partNumber: number; etag: string }>>;
  complete(parts: readonly Readonly<{ partNumber: number; etag: string }>[],): Promise<Readonly<{ etag?: string }>>;
  abort(): Promise<void>;
}>;


export function isR2Bucket(value: unknown): value is R2Bucket {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return ["get", "put", "delete", "list"].every((method) => typeof candidate[method] === "function");
}
