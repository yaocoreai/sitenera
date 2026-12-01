import { brotliCompress, constants, gzip } from "node:zlib";
import type { DocumentEncoding } from "../http/document-encoding.ts";

const minimumCompressionBytes = 16_384;

export async function compressDocumentHtml(bytes: Uint8Array, level = 1, encoding: Exclude<DocumentEncoding, "identity"> = "gzip") {
  if (bytes.byteLength < minimumCompressionBytes) return;
  const compressed = await new Promise<Buffer | undefined>(resolve => {
    const complete = (error: Error | null, value: Buffer) => resolve(error ? undefined : value);
    if (encoding === "br") brotliCompress(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: level } }, complete);
    else gzip(bytes, { level }, complete);
  });
  return compressed && compressed.byteLength <= bytes.byteLength * 0.875 ? compressed : undefined;
}
