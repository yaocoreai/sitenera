import type { RequestContext } from "../route/controller.ts";
import * as storage from "./public.ts";
import { storageReadUrlPurpose } from "./read-url.ts";
import { StorageUploadTicketError } from "./upload-ticket.ts";
import { storageValidator } from "./validator.ts";

export async function readStorageContent(ctx: RequestContext) {
  const query = ctx.parse(storageValidator.contentQuery, ctx.query, "query");
  try {
    const result = await storage.readStorageContent(ctx.app, {
      deliveryPath: query.deliveryPath,
      ...(query.storageKey ? { storageKey: query.storageKey } : {}),
    });
    return storageFile(ctx, result.body, result.contentType);
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function readStorageSigned(ctx: RequestContext) {
  const query = ctx.parse(storageValidator.readQuery, ctx.query, "query");
  try {
    const signer = await ctx.app.crypto();
    const result = await storage.readStorageSigned(ctx.app, {
      storageKey: query.storageKey,
      deliveryPath: query.deliveryPath,
      visibility: query.visibility,
      purpose: query.purpose,
      ...(query.disposition ? { disposition: query.disposition } : {}),
      expiresAt: query.expiresAt,
      signature: query.signature,
      sign: (canonical) => signer.digest(canonical, storageReadUrlPurpose),
    });
    const contentType = result.entry.contentType ?? "application/octet-stream";
    return storageFile(ctx, result.body, contentType, {
      filename: result.filename,
      inline: result.disposition === "inline",
    });
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function createStorageUpload(ctx: RequestContext) {
  const body = ctx.parse(storageValidator.uploadBody, ctx.body, "body");
  try {
    return ctx.json(await storage.createStorageUpload(ctx.app, body));
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function resumeStorageUpload(ctx: RequestContext) {
  const body = ctx.parse(storageValidator.uploadBody, ctx.body, "body");
  try {
    return ctx.json(await storage.resumeStorageUpload(ctx.app, body));
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function completeStorageUpload(ctx: RequestContext) {
  const body = ctx.parse(storageValidator.completeBody, ctx.body, "body");
  try {
    return ctx.json(await storage.completeStorageUpload(ctx.app, body));
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function readStorageUploadStatus(ctx: RequestContext) {
  const query = ctx.parse(storageValidator.statusQuery, ctx.query, "query");
  try {
    return ctx.json(await storage.readStorageUploadStatus(ctx.app, query));
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function signStorageUpload(ctx: RequestContext) {
  const body = ctx.parse(storageValidator.signBody, ctx.body, "body");
  try {
    return ctx.json(await storage.signStorageUpload(ctx.app, body));
  } catch (error) {
    failStorage(ctx, error);
  }
}

export async function abortStorageUpload(ctx: RequestContext) {
  const body = ctx.parse(storageValidator.sessionBody, ctx.body, "body");
  try {
    return ctx.json(await storage.abortStorageUpload(ctx.app, body));
  } catch (error) {
    failStorage(ctx, error);
  }
}

function failStorage(ctx: RequestContext, error: unknown): never {
  if (error instanceof storage.StorageCatalogNotFoundError) {
    ctx.fail(404, "storage_not_found", error.message);
  }
  if (error instanceof storage.StorageReadExpired) ctx.fail(410, "storage_read_expired", error.message);
  if (error instanceof storage.StorageReadInvalid) ctx.fail(403, "storage_read_invalid", error.message);
  if (error instanceof StorageUploadTicketError) ctx.fail(403, "storage_access_denied", error.message);
  if (error instanceof storage.StorageUploadError) ctx.fail(409, "storage_upload", error.message);
  if (error instanceof Error && (error.message === "APP_KEY is not configured" || error.message === "APP_KEY must contain at least 32 bytes")) {
    ctx.fail(500, "app_key_missing", error.message);
  }
  if (error instanceof TypeError || error instanceof SyntaxError) {
    ctx.fail(400, "storage_validation_failed", error.message);
  }
  throw error;
}

const scriptContentTypes = new Set([
  "application/javascript",
  "application/ecmascript",
  "application/x-javascript",
  "text/javascript",
  "text/ecmascript",
  "text/jscript",
]);
const activeDocumentTypes = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "image/svg",
  "text/xml",
  "application/xml",
]);

function storageFile(
  ctx: RequestContext,
  body: BodyInit | null,
  contentType: string,
  options?: Readonly<{ filename?: string; inline?: boolean }>,
) {
  ctx.header("x-content-type-options", "nosniff");
  const type = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (scriptContentTypes.has(type)) {
    return ctx.file(body, { contentType: "application/octet-stream", filename: options?.filename || "download" });
  }
  if (activeDocumentTypes.has(type)) {
    ctx.header("content-security-policy", "default-src 'none'; sandbox");
    return ctx.file(body, { contentType, filename: options?.filename || "download" });
  }
  if (options?.inline) {
    ctx.header("content-disposition", contentDisposition("inline", options.filename || "file"));
    return ctx.file(body, { contentType });
  }
  return ctx.file(body, {
    contentType,
    ...(options?.filename === undefined ? {} : { filename: options.filename }),
  });
}

function contentDisposition(disposition: "inline" | "attachment", filename: string) {
  const encoded = encodeURIComponent(filename);
  const ascii = filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
