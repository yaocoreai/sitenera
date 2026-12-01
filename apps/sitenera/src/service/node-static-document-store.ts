import { mkdir, link, open, unlink, writeFile, readFile } from "node:fs/promises";
import { readFileSync, renameSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import type { StaticDocumentStore } from "./static-document-release.ts";

const validKey = /^static-document\/v1\/[a-f0-9]{64}\/(?:current|[a-f0-9-]{36}\/(?:open|opt-in|opt-out|shared)\.html(?:\.(?:gz|br))?)$/;
const maxMetadata = 16 * 1024;
type ObjectMetadata = { etag: string; customMetadata?: Record<string, string> };

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

function metadata(buffer: Buffer): ObjectMetadata {
  const value: ObjectMetadata = JSON.parse(buffer.toString("utf8"));
  if (typeof value?.etag !== "string") throw new Error("Invalid static document file metadata");
  return value;
}

async function replacePointer(root: string, file: string, temporary: string, condition: Headers) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(root, ".pointer-lock.sqlite"));
  const deadline = performance.now() + 1500;
  try {
    for (;;) {
      try {
        db.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        if (Reflect.get(Object(error), "errcode") !== 5 || performance.now() >= deadline) throw error;
        await delay(20);
      }
    }
    let previous: ObjectMetadata | undefined;
    try {
      const data = readFileSync(file);
      previous = metadata(data.subarray(4, 4 + data.readUInt32BE()));
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    if (previous ? condition.get("If-Match") !== '"' + previous.etag + '"' : condition.get("If-None-Match") !== "*") return false;
    renameSync(temporary, file);
    db.exec("COMMIT");
    return true;
  } finally {
    db.close();
  }
}

export function openNodeStaticDocumentStore(root: unknown): StaticDocumentStore | undefined {
  if (typeof root !== "string" || !isAbsolute(root)) return;

  return {
    async get(key) {
      if (!validKey.test(key)) throw new Error("Invalid static document key");
      const path = join(root, key);
      if (key.endsWith("/current")) {
        const data = await readFile(path).catch((error: unknown) => {
          if (errorCode(error) === "ENOENT") return null;
          throw error;
        });
        if (!data) return null;
        const offset = 4 + data.readUInt32BE();
        const body = data.subarray(offset);
        return { key, ...metadata(data.subarray(4, offset)), size: body.byteLength, body: new Response(body).body };
      }
      const file = await open(path, "r").catch((error: unknown) => {
        if (errorCode(error) === "ENOENT") return null;
        throw error;
      });
      if (!file) return null;
      try {
        const length = Buffer.alloc(4);
        if ((await file.read(length, 0, 4, 0)).bytesRead !== 4) throw new Error("Truncated static document file");
        const headerSize = length.readUInt32BE();
        if (headerSize > maxMetadata) throw new Error("Static document metadata is too large");
        const header = Buffer.alloc(headerSize);
        if ((await file.read(header, 0, headerSize, 4)).bytesRead !== headerSize) throw new Error("Truncated static document metadata");
        const info = metadata(header);
        return { key, ...info, body: Readable.toWeb(file.createReadStream({ start: 4 + headerSize })) as ReadableStream<Uint8Array> };
      } catch (error) {
        await file.close();
        throw error;
      }
    },
    async put(key, value, options) {
      if (!validKey.test(key) || !(options?.onlyIf instanceof Headers)) throw new Error("Invalid static document write");
      const path = join(root, key);
      const etag = crypto.randomUUID();
      const temp = path + "." + etag;
      const header = Buffer.from(JSON.stringify({ etag, customMetadata: options.customMetadata }));
      if (header.length > maxMetadata) throw new Error("Static document metadata is too large");
      const length = Buffer.alloc(4);
      length.writeUInt32BE(header.length);
      const bytes = Buffer.from(await new Response(value).arrayBuffer());
      await mkdir(dirname(path), { recursive: true });
      try {
        await writeFile(temp, Buffer.concat([length, header, bytes]), { flag: "wx", mode: 0o600, flush: true });
        if (key.endsWith("/current")) {
          if (!await replacePointer(root, path, temp, options.onlyIf)) return null;
        } else {
          if (options.onlyIf.get("If-None-Match") !== "*") throw new Error("Static document artifacts are immutable");
          try {
            await link(temp, path);
          } catch (error) {
            if (errorCode(error) === "EEXIST") return null;
            throw error;
          }
        }
        return { etag };
      } finally {
        await unlink(temp).catch((error: unknown) => { if (errorCode(error) !== "ENOENT") throw error; });
      }
    },
  };
}
