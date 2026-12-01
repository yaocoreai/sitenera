import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { firstServiceOrigin, readAppKey, readOptionalString } from "@platform/environment/read.ts";
import { resolveRepositoryPath } from "@platform/environment/repository.ts";
import type { ObjectStorage, StoragePutOptions } from "./contracts.ts";
import { createLocalR2UploadSigner } from "./r2-local.ts";

type FileRecord = {
  key: string;
  etag: string;
  contentType?: string;
  metadata?: Readonly<Record<string, string>>;
  multipart?: { uploadId: string; partsDigest: string };
};

const digest = (key: string) => createHash("sha256").update(key).digest("hex");
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export function filesystemUploadSecret(environment: Readonly<Record<string, unknown>>) {
  const key = readAppKey(environment);
  if (!key) throw new Error("APP_KEY is required for filesystem storage");
  return `filesystem-upload:${key}`;
}

export function openFilesystemStorage(environment: Readonly<Record<string, unknown>>): FilesystemStorage {
  const folder = readOptionalString(environment.STORAGE_DIR, "STORAGE_DIR");
  if (!folder) throw new Error("STORAGE_DIR is required for filesystem storage");
  const storage = createFilesystemStorage(resolveRepositoryPath(folder));
  return {
    ...storage,
    ...createLocalR2UploadSigner(firstServiceOrigin(environment.SERVICE_ORIGINS), filesystemUploadSecret(environment), storage.prepareWrite),
  };
}

type FilesystemStorage = Omit<ObjectStorage, "uploadPart"> & {
  prepareWrite(key: string): Promise<string>;
  receiveWrite(key: string, writeId: string, body: BodyInit, options: StoragePutOptions): Promise<{ etag: string }>;
  uploadPart(key: string, uploadId: string, number: number, body: BodyInit, sizeBytes?: number): Promise<{ etag: string }>;
};

export function createFilesystemStorage(root: string): FilesystemStorage {
  const objects = join(root, "objects");
  const objectPath = (key: string) => join(objects, digest(key));
  const singleUploadPath = (key: string) => join(root, "single", digest(key));
  const uploadPath = (key: string, id: string) => join(root, "multipart", digest(JSON.stringify([key, id])));
  const partPath = (folder: string, number: number) => join(folder, digest(String(number)));

  return {
    async prepareWrite(key) {
      const writeId = randomUUID();
      await mkdir(join(singleUploadPath(key), digest(writeId)), { recursive: true, mode: 0o700 });
      return writeId;
    },
    async receiveWrite(key, writeId, body, options) {
      const folder = join(singleUploadPath(key), digest(writeId));
      await mkdir(objects, { recursive: true, mode: 0o700 });
      return writeRecord(objectPath(key), bodyChunks(body), { key, ...options, ifAbsent: true }, folder);
    },
    async get(key) {
      const record = await readRecord(objectPath(key));
      if (!record) return null;
      const { file, size, metadata } = record;
      if (size === 0) await file.close();
      const body = size === 0 ? new Response("").body :
        Readable.toWeb(file.createReadStream({ start: 0, end: size - 1 })) as ReadableStream<Uint8Array>;
      return { key, body, size, etag: metadata.etag, contentType: metadata.contentType, checksumSha256: metadata.etag };
    },
    async put(key, body, options) {
      await mkdir(objects, { recursive: true, mode: 0o700 });
      return writeRecord(objectPath(key), bodyChunks(body), { ...options, key });
    },
    async delete(key) {
      await rm(singleUploadPath(key), { recursive: true, force: true });
      await rm(objectPath(key), { force: true });
    },
    async list({ prefix = "", cursor, limit = 1000 } = {}) {
      const files = await readdir(objects).catch(error => {
        if (missing(error)) return [];
        throw error;
      });
      const matches = [];
      for (const name of files) {
        if (!/^[0-9a-f]{64}$/.test(name)) continue;
        const record = await readRecord(join(objects, name));
        if (!record) continue;
        await record.file.close();
        const { key, etag } = record.metadata;
        if (key.startsWith(prefix) && (cursor === undefined || key > cursor)) matches.push({ key, etag, size: record.size });
      }
      matches.sort((left, right) => left.key < right.key ? -1 : Number(left.key > right.key));
      const page = matches.slice(0, Math.max(1, Math.min(limit, 1000)));
      const truncated = matches.length > page.length;
      return { objects: page, truncated, cursor: truncated ? page.at(-1)?.key : undefined };
    },
    async createMultipart(key, options) {
      const uploadId = randomUUID();
      const folder = uploadPath(key, uploadId);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      try {
        await writeFile(join(folder, "manifest"), JSON.stringify(options ?? {}), { mode: 0o600 });
        return { uploadId };
      } catch (error) {
        await rm(folder, { force: true, recursive: true });
        throw error;
      }
    },
    async uploadPart(key, uploadId, number, body, sizeBytes) {
      return writeRecord(partPath(uploadPath(key, uploadId), number), bodyChunks(body), { key, sizeBytes });
    },
    async completeMultipart(key, uploadId, parts) {
      const folder = uploadPath(key, uploadId);
      const multipart = { uploadId, partsDigest: digest(JSON.stringify(parts.map(part => [part.partNumber, part.etag]))) };
      const completed = async () => {
        const previous = await readRecord(objectPath(key));
        if (!previous) return;
        await previous.file.close();
        if (previous.metadata.multipart?.uploadId !== uploadId) return;
        if (previous.metadata.multipart.partsDigest !== multipart.partsDigest) {
          throw new Error("Storage multipart upload was completed with different parts");
        }
        return { etag: previous.metadata.etag };
      };
      let result = await completed();
      if (!result) {
        try {
          const options = JSON.parse(await readFile(join(folder, "manifest"), "utf8")) as StoragePutOptions;
          await mkdir(objects, { recursive: true, mode: 0o700 });
          result = await writeRecord(objectPath(key), readParts(folder, parts), { ...options, key, multipart }, folder);
        } catch (error) {
          result = await completed();
          if (!result) throw error;
        }
      }
      await rm(folder, { recursive: true, force: true });
      return result;
    },
    async abortMultipart(key, uploadId) {
      try {
        await rm(uploadPath(key, uploadId), { recursive: true });
      } catch (error) {
        if (!missing(error)) throw error;
        throw multipartClosed(error);
      }
      const published = await readRecord(objectPath(key));
      if (!published) return;
      await published.file.close();
      if (published.metadata.multipart?.uploadId === uploadId) throw multipartClosed();
    },
  };

  async function* readParts(folder: string, parts: readonly { partNumber: number; etag: string }[]) {
    for (const part of parts) {
      const record = await readRecord(partPath(folder, part.partNumber));
      if (!record) throw new Error("Storage upload part is missing");
      if (record.metadata.etag !== part.etag || record.size === 0) {
        await record.file.close();
        if (record.metadata.etag !== part.etag) throw new Error("Storage upload part ETag does not match");
        continue;
      }
      yield* record.file.createReadStream({ start: 0, end: record.size - 1 });
    }
  }
}

function multipartClosed(cause?: unknown) {
  const error = new Error("Storage multipart upload is closed", { cause });
  error.name = "NoSuchUpload";
  return error;
}

async function* bodyChunks(body: BodyInit | null) {
  const stream = new Response(body).body;
  if (stream) yield* Readable.fromWeb(stream as Parameters<typeof Readable.fromWeb>[0]);
}

async function writeRecord(
  path: string, chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  options: StoragePutOptions & Pick<FileRecord, "key" | "multipart">, temporaryDirectory?: string,
) {
  const temporary = temporaryDirectory ? join(temporaryDirectory, randomUUID()) : `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, "wx", 0o600);
  const hash = createHash("sha256");
  let etag = "";
  try {
    await pipeline(content(), file.createWriteStream());
    if (options.ifAbsent) await link(temporary, path);
    else await rename(temporary, path);
    return { etag };
  } finally {
    try { await file.close(); }
    finally { await rm(temporary, { force: true }); }
  }

  async function* content() {
    let size = 0;
    for await (const chunk of chunks) {
      size += chunk.byteLength;
      if (options.sizeBytes !== undefined && size > options.sizeBytes) throw new RangeError("Storage upload size mismatch");
      hash.update(chunk);
      yield chunk;
    }
    if (options.sizeBytes !== undefined && size !== options.sizeBytes) throw new RangeError("Storage upload size mismatch");
    etag = hash.digest("hex");
    const metadata = Buffer.from(JSON.stringify({ key: options.key, etag, multipart: options.multipart, contentType: options.contentType, metadata: options.metadata }));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(metadata.length);
    yield metadata;
    yield length;
  }
}

async function readRecord(path: string) {
  const file = await open(path, "r").catch(error => {
    if (missing(error)) return null;
    throw error;
  });
  if (!file) return null;
  try {
    const { size } = await file.stat();
    const trailer = Buffer.alloc(4);
    if (size < 4 || (await file.read(trailer, 0, 4, size - 4)).bytesRead !== 4) throw new Error("Invalid storage record");
    const length = trailer.readUInt32BE();
    const contentSize = size - 4 - length;
    if (contentSize < 0) throw new Error("Invalid storage record");
    const encoded = Buffer.alloc(length);
    if ((await file.read(encoded, 0, length, contentSize)).bytesRead !== length) throw new Error("Invalid storage metadata");
    return { file, size: contentSize, metadata: JSON.parse(encoded.toString()) as FileRecord };
  } catch (error) {
    await file.close();
    throw error;
  }
}
