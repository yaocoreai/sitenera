import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Readable } from "node:stream";
import { readS3Config } from "@platform/environment/read.ts";
import type { ServiceDeployment } from "@platform/runtime/deployment.ts";
import type {
  ObjectStorage,
  StorageObject,
  StoragePutOptions,
} from "@platform/storage/contracts.ts";

export type S3StorageConfig = Readonly<{
  endpoint: string;
  publicEndpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}>;

export function openS3Storage(
  environment: Readonly<Record<string, unknown>>,
  deployment: Exclude<ServiceDeployment, "workers">,
): ObjectStorage {
  return createS3Storage(readS3StorageConfig(environment, deployment));
}

export function readS3StorageConfig(
  environment: Readonly<Record<string, unknown>>,
  deployment: Exclude<ServiceDeployment, "workers">,
): S3StorageConfig {
  return readS3Config(environment, deployment);
}

export function createS3Storage(config: S3StorageConfig): ObjectStorage {
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    requestChecksumCalculation: "WHEN_REQUIRED",
    forcePathStyle: config.forcePathStyle,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
  const signingClient = new S3Client({
    endpoint: config.publicEndpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
  const target = (key: string) => ({ Bucket: config.bucket, Key: key });
  const localS3rver = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(config.endpoint).hostname)
    && config.accessKeyId === "S3RVER" && config.secretAccessKey === "S3RVER";
  return {
    capabilities: () => ({ signedPut: true, signedUploadPart: true, signedGet: true }),
    async get(key): Promise<StorageObject | null> {
      try {
        const result = await client.send(new GetObjectCommand(target(key)));
        return {
          key,
          body: toWebStream(result.Body),
          size: result.ContentLength,
          contentType: result.ContentType,
          etag: normalizeEtag(result.ETag),
        };
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async put(key, value, options?: StoragePutOptions) {
      const result = await client.send(
        new PutObjectCommand({
          ...target(key),
          Body: value instanceof ReadableStream && options?.sizeBytes !== undefined
            ? Readable.fromWeb(value as Parameters<typeof Readable.fromWeb>[0])
            : await bodyBytes(value),
          ContentLength: options?.sizeBytes,
          IfNoneMatch: options?.ifAbsent ? "*" : undefined,
          ContentType: options?.contentType,
          Metadata: options?.metadata,
        }),
      );
      return { etag: normalizeEtag(result.ETag) };
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand(target(key)));
    },
    async list(options = {}) {
      if (localS3rver) {
        const result = await client.send(new ListObjectsCommand({
          Bucket: config.bucket,
          Prefix: options.prefix,
          Marker: options.cursor,
          MaxKeys: Math.max(1, Math.min(options.limit ?? 1000, 1000)),
        }));
        const objects = (result.Contents ?? []).flatMap((object) => object.Key
          ? [{ key: object.Key, size: object.Size, etag: normalizeEtag(object.ETag) }]
          : []);
        const cursor = result.IsTruncated ? result.NextMarker ?? objects.at(-1)?.key : undefined;
        if (result.IsTruncated && !cursor) throw new Error("S3 did not return a continuation marker");
        return { objects, truncated: result.IsTruncated === true, ...(cursor ? { cursor } : {}) };
      }
      const result = await client.send(
        new ListObjectsV2Command({
          Bucket: config.bucket,
          Prefix: options.prefix,
          ContinuationToken: options.cursor,
          MaxKeys: Math.max(1, Math.min(options.limit ?? 1000, 1000)),
        }),
      );
      return {
        objects: (result.Contents ?? []).flatMap((object) =>
          object.Key
            ? [{ key: object.Key, size: object.Size, etag: normalizeEtag(object.ETag) }]
            : [],
        ),
        truncated: result.IsTruncated === true,
        ...(result.NextContinuationToken ? { cursor: result.NextContinuationToken } : {}),
      };
    },
    async createMultipart(key, options) {
      const result = await client.send(
        new CreateMultipartUploadCommand({
          ...target(key),
          ContentType: options?.contentType,
          Metadata: options?.metadata,
        }),
      );
      if (!result.UploadId) throw new Error("S3 did not return a multipart upload id");
      return { uploadId: result.UploadId };
    },
    async uploadPart(key, uploadId, partNumber, value) {
      const result = await client.send(
        new UploadPartCommand({
          ...target(key),
          UploadId: uploadId,
          PartNumber: partNumber,
          Body: await bodyBytes(value),
        }),
      );
      const etag = normalizeEtag(result.ETag);
      if (!etag) throw new Error("S3 did not return a multipart part ETag");
      return { etag };
    },
    async completeMultipart(key, uploadId, parts) {
      const result = await client.send(
        new CompleteMultipartUploadCommand({
          ...target(key),
          UploadId: uploadId,
          MultipartUpload: {
            Parts: parts.map((part) => ({
              ETag: part.etag,
              PartNumber: part.partNumber,
            })),
          },
        }),
      );
      return { etag: normalizeEtag(result.ETag) };
    },
    async abortMultipart(key, uploadId) {
      await client.send(new AbortMultipartUploadCommand({ ...target(key), UploadId: uploadId }));
    },
    async signPut(key, expiresInSeconds, options) {
      const headers = {
        "if-none-match": "*",
        ...(options?.metadata
          ? Object.fromEntries(
              Object.entries(options.metadata).map(([name, value]) => [
                `x-amz-meta-${name.toLowerCase()}`,
                value,
              ]),
            )
          : {}),
      };
      const url = await getSignedUrl(
        signingClient,
        new PutObjectCommand({
          ...target(key),
          ContentType: options?.contentType,
          Metadata: options?.metadata,
          IfNoneMatch: "*",
          ContentLength: options?.sizeBytes,
        }),
        { expiresIn: signedExpiry(expiresInSeconds), signableHeaders: new Set(["if-none-match", ...(options?.sizeBytes === undefined ? [] : ["content-length"])]) },
      );
      return { method: "PUT", url, headers };
    },
    async signUploadPart(key, uploadId, partNumber, expiresInSeconds, sizeBytes) {
      const url = await getSignedUrl(
        signingClient,
        new UploadPartCommand({
          ...target(key),
          UploadId: uploadId,
          PartNumber: partNumber,
          ContentLength: sizeBytes,
        }),
        { expiresIn: signedExpiry(expiresInSeconds), ...(sizeBytes === undefined ? {} : { signableHeaders: new Set(["content-length"]) }) },
      );
      return { method: "PUT", url };
    },
    async signGet(key, expiresInSeconds, options) {
      const url = await getSignedUrl(
        signingClient,
        new GetObjectCommand({
          ...target(key),
          ResponseContentType: options?.contentType,
          ResponseContentDisposition: options?.disposition,
        }),
        { expiresIn: signedExpiry(expiresInSeconds) },
      );
      return { method: "GET", url };
    },
    close() {
      client.destroy();
      signingClient.destroy();
    },
  };
}

function signedExpiry(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("Invalid S3 signed URL expiry");
  return Math.min(value, 604_800);
}

async function bodyBytes(value: BodyInit | null): Promise<Uint8Array> {
  return new Uint8Array(await new Response(value).arrayBuffer());
}

function toWebStream(body: unknown): ReadableStream<Uint8Array> | null {
  if (!body) return null;
  if (typeof (body as { transformToWebStream?: unknown }).transformToWebStream === "function") {
    return (body as { transformToWebStream(): ReadableStream<Uint8Array> }).transformToWebStream();
  }
  if (body instanceof Readable) return Readable.toWeb(body) as ReadableStream<Uint8Array>;
  if (body instanceof ReadableStream) return body as ReadableStream<Uint8Array>;
  throw new Error("Unsupported S3 response body");
}

function normalizeEtag(value: string | undefined): string | undefined {
  return value?.replace(/^"|"$/g, "");
}

function isMissing(error: unknown): boolean {
  const value = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return value?.name === "NoSuchKey" || value?.$metadata?.httpStatusCode === 404;
}
